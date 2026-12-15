import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function card() {
  const { userId, codes } = await seedFixture(db, { cards: 1 });
  const { rows } = await db.query<{ id: string }>(`select id from public.cards where code = $1`, [
    codes[0],
  ]);
  return { userId, cardId: rows[0]!.id, code: codes[0]! };
}

const submit = (
  userId: string,
  cardId: string,
  name = 'Tom Hargreaves',
  email = 'tom@example.com',
) =>
  db.query<{ saved: boolean }>(
    `select public.save_card_lead($1, $2, $3, $4, null, null, null, true, 'v1', true) as saved`,
    [cardId, userId, name, email],
  );

const lead = (userId: string, cardId: string, over: Record<string, unknown> = {}) =>
  db.query(
    `insert into public.card_leads(user_id, card_id, name, email, phone, card_unverified, consent_version)
     values ($1, $2, $3, $4, $5, $6, 'v1') returning id`,
    [
      userId,
      cardId,
      over.name ?? 'Tom Hargreaves',
      over.email ?? 'tom@example.com',
      over.phone ?? null,
      over.unverified ?? true,
    ],
  );

describe('card_leads (T-030)', () => {
  it.each(['submission', 'reassignment'])(
    'keeps the lead with the right owner when %s wins the race',
    async (first) => {
      const { userId, cardId, code } = await card();
      const { userId: newOwner } = await seedFixture(db, { cards: 0 });
      const save = () => submit(userId, cardId);
      const move = () => db.query('select public.ops_reassign_card($1, $2)', [code, newOwner]);
      // PGlite queues queries on one connection. Queue both requests in each acquisition
      // order, using the owner already resolved by the submission in both cases.
      const [winner, loser] = await Promise.allSettled(
        first === 'submission' ? [save(), move()] : [move(), save()],
      );
      expect(winner.status).toBe('fulfilled');
      expect(loser).toMatchObject({
        status: 'rejected',
        reason: { message: first === 'submission' ? 'card_in_use' : 'card_owner_changed' },
      });
      const { rows: owners } = await db.query('select user_id from public.cards where id = $1', [
        cardId,
      ]);
      const { rows: leads } = await db.query(
        'select user_id from public.card_leads where card_id = $1',
        [cardId],
      );
      expect(owners).toEqual([{ user_id: first === 'submission' ? userId : newOwner }]);
      expect(leads).toEqual(first === 'submission' ? [{ user_id: userId }] : []);
    },
  );

  it('enqueues once by lead ID as service role and cascades on individual deletion', async () => {
    const { userId, cardId } = await card();
    await db.exec('set role service_role');
    try {
      expect((await submit(userId, cardId)).rows).toEqual([{ saved: true }]);
      expect((await submit(userId, cardId, 'Overwrite')).rows).toEqual([{ saved: false }]);
    } finally {
      await db.exec('reset role');
    }
    const { rows: leads } = await db.query<{ id: string; name: string }>(
      'select id, name from public.card_leads where card_id = $1',
      [cardId],
    );
    expect(leads).toEqual([{ id: expect.any(String), name: 'Tom Hargreaves' }]);
    const id = leads[0]!.id;
    const jobs = () =>
      db.query('select type, user_id, payload from public.jobs where lead_id = $1', [id]);
    expect((await jobs()).rows).toEqual([
      { type: 'notify_card_lead', user_id: userId, payload: {} },
    ]);
    await db.query('delete from public.card_leads where id = $1 and user_id = $2', [id, userId]);
    expect((await jobs()).rows).toEqual([]);
  });

  it('rolls back the lead if queue insertion fails', async () => {
    const { userId, cardId } = await card();
    await db.exec(
      "alter table public.jobs add constraint test_block_lead_alert check (type <> 'notify_card_lead') not valid",
    );
    try {
      await expect(submit(userId, cardId)).rejects.toThrow(/test_block_lead_alert/);
      expect(
        (await db.query('select id from public.card_leads where card_id = $1', [cardId])).rows,
      ).toEqual([]);
    } finally {
      await db.exec('alter table public.jobs drop constraint test_block_lead_alert');
    }
  });

  it('stores a lead for the owner without touching sessions or the card', async () => {
    const { userId, cardId } = await card();
    await lead(userId, cardId);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.sessions`,
    );
    expect(rows[0]!.n).toBe(0);
    const cardRow = await db.query<{ status: string; verified_at: string | null }>(
      `select status, verified_at from public.cards where id = $1`,
      [cardId],
    );
    expect(cardRow.rows[0]).toEqual({ status: 'available', verified_at: null });
  });

  it('keeps one lead per card and email, and refuses malformed values', async () => {
    const { userId, cardId } = await card();
    await lead(userId, cardId);
    await expect(lead(userId, cardId)).rejects.toThrow(/card_leads_one_per_email/);
    await expect(lead(userId, cardId, { email: 'Tom@Example.com' })).rejects.toThrow();
    await expect(lead(userId, cardId, { email: 'nope' })).rejects.toThrow();
    await expect(lead(userId, cardId, { name: '  ', email: 'a@b.co' })).rejects.toThrow();
    await expect(lead(userId, cardId, { phone: '12345', email: 'c@d.co' })).rejects.toThrow();
    await lead(userId, cardId, { phone: '+447700900123', email: 'e@f.co' });
  });

  it('is closed to every API role (service role only)', async () => {
    const { userId, cardId } = await card();
    await lead(userId, cardId);
    const attempts = [
      () => db.query('select * from public.card_leads'),
      () => lead(userId, cardId, { email: 'z@z.co' }),
      () => submit(userId, cardId),
    ];
    for (const role of ['anon', 'authenticated']) {
      for (const attempt of attempts) {
        await db.exec('begin');
        try {
          await db.exec(`set local role ${role}`);
          await expect(attempt()).rejects.toThrow(/permission denied/);
        } finally {
          await db.exec('rollback');
        }
      }
    }
  });

  it('goes with the card when the card is deleted', async () => {
    const { userId, cardId } = await card();
    await lead(userId, cardId);
    await db.query(`delete from public.cards where id = $1`, [cardId]);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.card_leads where card_id = $1`,
      [cardId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('is purged with the sessions’ twelve-month retention, keeping recent leads', async () => {
    const { userId, cardId } = await card();
    await submit(userId, cardId, 'Old lead', 'old@example.com');
    await submit(userId, cardId, 'New lead', 'new@example.com');
    const jobs = () =>
      db.query<{ lead_id: string; payload: unknown }>(
        'select lead_id, payload from public.jobs where user_id = $1',
        [userId],
      );
    expect((await jobs()).rows).toHaveLength(2);
    await db.query(
      `update public.card_leads set created_at = '2025-01-01', consent_at = '2025-01-01'
        where email = 'old@example.com'`,
    );
    await db.query(`update public.card_leads set created_at = '2026-09-01', consent_at = '2026-09-01'
        where email = 'new@example.com'`);
    await db.query(`select public.purge_expired_sessions(12, $1)`, ['2026-12-04T00:00:00Z']);
    const { rows } = await db.query<{ id: string; email: string }>(
      `select id, email from public.card_leads where card_id = $1`,
      [cardId],
    );
    expect(rows.map((r) => r.email)).toEqual(['new@example.com']);
    expect((await jobs()).rows).toEqual([{ lead_id: rows[0]!.id, payload: {} }]);
  });
});
