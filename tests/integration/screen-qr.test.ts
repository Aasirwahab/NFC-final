import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateCode } from '@/lib/domain/codes';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const newCode = () => generateCode((size) => crypto.getRandomValues(new Uint8Array(size)));
const issue = (userId: string, code = newCode()) =>
  db.query<{ code: string }>('select * from public.issue_screen_card($1, $2)', [userId, code]);
const tap = (userId: string, code: string) =>
  db.query<{ id: string }>('select * from public.tap_register_card($1, $2, $3, $4)', [
    crypto.randomUUID(),
    code,
    userId,
    'prospect_tap',
  ]);

async function issueCode(userId: string) {
  return (await issue(userId)).rows[0]!.code;
}

describe('Phone Card database boundaries', () => {
  it('binds before five minutes, rejects a second scan and never reuses the scanned code', async () => {
    const { userId } = await seedFixture(db, { cards: 0 });
    const code = await issueCode(userId);
    await db.query(
      "update public.cards set screen_issued_at = clock_timestamp() - interval '4 minutes 59 seconds' where code = $1",
      [code],
    );
    const [first, second] = await Promise.allSettled([tap(userId, code), tap(userId, code)]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { message: 'card_already_assigned' },
    });
    if (first.status !== 'fulfilled') throw first.reason;
    const id = first.value.rows[0]!.id;
    await issue(userId);
    await expect(db.query('select public.release_card($1, $2)', [id, userId])).rejects.toThrow(
      /card_not_releasable/,
    );
    expect(
      (await db.query('select id from public.sessions where user_id = $1', [userId])).rows,
    ).toEqual([{ id }]);
  });

  it('rejects first binding at five minutes and rolls back the claim', async () => {
    const { userId } = await seedFixture(db, { cards: 0 });
    const code = await issueCode(userId);
    await db.query(
      "update public.cards set screen_issued_at = clock_timestamp() - interval '5 minutes' where code = $1",
      [code],
    );
    await expect(tap(userId, code)).rejects.toThrow(/screen_qr_expired/);
    expect(
      (await db.query('select status from public.cards where code = $1', [code])).rows,
    ).toEqual([{ status: 'available' }]);
  });

  it('retires an unclaimed code on reissue and permanently reserves it', async () => {
    const {
      userId,
      codes: [physical],
    } = await seedFixture(db, { cards: 1 });
    const old = await issueCode(userId);
    const current = await issueCode(userId);
    await expect(tap(userId, old)).rejects.toThrow(/card_already_assigned/);
    await tap(userId, current);
    await tap(userId, physical!);
    await db.query('delete from public.cards where code = $1', [old]);
    await expect(issue(userId, old)).rejects.toThrow(/card_already_assigned/);
  });

  it('counts retired codes toward the 30/hour cap and allows issuance only to the service role', async () => {
    const { userId } = await seedFixture(db, { cards: 0 });
    await db.exec('set role authenticated');
    try {
      await expect(issue(userId)).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('reset role');
    }
    for (let i = 0; i < 30; i++) expect((await issue(userId)).rows).toHaveLength(1);
    expect((await issue(userId)).rows).toEqual([]);
  });
});
