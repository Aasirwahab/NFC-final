import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestDb, seedFixture, type TestDb } from './harness';

import { pageGate, resolveCode } from '@/lib/db/landing';

vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/db/showcase', () => ({ loadShowcase: async () => ({ items: [], quote: null }) }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from(table: string) {
      const clauses: string[] = [];
      const values: unknown[] = [];
      const read = async () =>
        db.query(
          `select * from public.${table} ${clauses.length ? `where ${clauses.join(' and ')}` : ''}`,
          values,
        );
      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          clauses.push(`${column} = $${values.push(value)}`);
          return query;
        },
        in: () => query,
        limit: () => query,
        order: () => query,
        maybeSingle: async () => ({ data: (await read()).rows[0] ?? null, error: null }),
        then: async (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
          resolve({ data: (await read()).rows, error: null }),
      };
      return query;
    },
  }),
}));

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db?.close();
});

async function createLead(userId: string, id = crypto.randomUUID()) {
  await db.query('select public.create_rep_lead($1, $2)', [id, userId]);
  return id;
}
const bind = (id: string, user: string, code: string) =>
  db.query('select public.connect_lead_card($1, $2, $3)', [id, user, code]);
const save = (id: string, user: string, details: object, enqueue = false) =>
  db.query('select * from public.save_session_details($1, $2, $3::jsonb, $4)', [
    id,
    user,
    JSON.stringify(details),
    enqueue,
  ]);

it('runs the published rollback and restores the previous save and event functions', async () => {
  const migration = '20261210023358_card_free_leads.sql';
  const sql = readFileSync(`supabase/migrations/${migration}`, 'utf8');
  const rollback = sql
    .split('-- BEGIN ROLLBACK\n')[1]!
    .split('-- END ROLLBACK')[0]!
    .replace(/^-- ?/gm, '');
  const previous = await createTestDb(migration);
  const functions = `select pg_get_functiondef(signature::regprocedure) as definition
    from unnest(array['public.save_session_details(uuid,uuid,jsonb,boolean)', 'public.pick_event(uuid)'])
    as signatures(signature)`;
  try {
    const originals = (await previous.query(functions)).rows;
    await previous.exec(sql);
    await previous.exec(rollback);
    expect((await previous.query(functions)).rows).toEqual(originals);
  } finally {
    await previous.close();
  }
});

it('creates blank leads in the current event, sharing numbering with physical registration', async () => {
  const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
  await db.query('update public.events set event_date = current_date where id = $1', [eventId]);
  const a = await createLead(userId);
  await createLead(userId, a);
  const physical = crypto.randomUUID();
  await db.query("select public.tap_register_card($1, $2, $3, 'test')", [
    physical,
    codes[0],
    userId,
  ]);
  const b = await createLead(userId);
  expect(
    (
      await db.query(
        'select id, event_id, card_id, prospect_name, event_sequence_number from public.sessions where user_id = $1 order by event_sequence_number',
        [userId],
      )
    ).rows,
  ).toEqual([
    { id: a, event_id: eventId, card_id: null, prospect_name: null, event_sequence_number: 1 },
    {
      id: physical,
      event_id: eventId,
      card_id: expect.any(String),
      prospect_name: null,
      event_sequence_number: 2,
    },
    { id: b, event_id: eventId, card_id: null, prospect_name: null, event_sequence_number: 3 },
  ]);
});

it('keeps even a completed draft out of code-based reads and card stock until a card is connected', async () => {
  const { userId, codes } = await seedFixture(db, { cards: 1 });
  const id = await createLead(userId);
  const [code] = codes as [string];
  await db.query(
    "update public.sessions set prospect_name = 'Memory only', custom_problems = 'Delivery delays', details_completed_at = now(), generated_pitch = 'Private until connected', enrichment_status = 'completed', registered_at = now() - interval '25 hours' where id = $1",
    [id],
  );
  const resolve = (input: string) =>
    db.query(
      "select s.id, s.generated_pitch from public.cards c join public.sessions s on s.card_id = c.id where c.code = $1 and s.status = 'active'",
      [input],
    );
  expect(await resolveCode(id, null)).toEqual({ audience: 'missing' });
  expect(await pageGate(id)).toEqual({ kind: 'missing' });
  expect(await pageGate(code)).toEqual({ kind: 'no_session' });
  expect(await resolveCode(code, null)).toMatchObject({ audience: 'owner', sessionId: null });
  expect((await resolve(id)).rows).toEqual([]);
  expect((await resolve(code)).rows).toEqual([]);
  expect(
    (
      await db.query(
        'select 1 from public.ops_card_stock() where user_id = $1 and in_stock = 1 and handed_out = 0',
        [userId],
      )
    ).rows,
  ).toHaveLength(1);
  await expect(
    db.query("select public.approve_pitch($1, $2, true, 1, 'completed')", [id, userId]),
  ).rejects.toThrow('card_required');
  await db.query('select public.enable_review_before_live($1)', [userId]);
  expect(
    (await db.query('select pitch_approved_at from public.sessions where id = $1', [id])).rows,
  ).toEqual([{ pitch_approved_at: null }]);
  await db.query('select public.queue_no_tap_followups()');
  expect((await db.query('select 1 from public.jobs where session_id = $1', [id])).rows).toEqual(
    [],
  );
  await bind(id, userId, code);
  await bind(id, userId, code);
  expect((await resolve(code)).rows).toEqual([{ id, generated_pitch: 'Private until connected' }]);
  expect(await pageGate(code)).toMatchObject({ kind: 'held', session: { id } });
  expect(
    (
      await db.query(
        'select 1 from public.ops_card_stock() where user_id = $1 and in_stock = 0 and handed_out = 1',
        [userId],
      )
    ).rows,
  ).toHaveLength(1);
  expect(
    (
      await db.query(
        "select 1 from public.session_events where session_id = $1 and type = 'card_connected'",
        [id],
      )
    ).rows,
  ).toHaveLength(1);
});

it('uses the nearest dated event outside the first-tap window and Unsorted without a dated event', async () => {
  const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
  const eventFor = async (id: string) =>
    (
      await db.query<{ event_id: string }>('select event_id from public.sessions where id = $1', [
        id,
      ])
    ).rows[0]!;
  const unsorted = await eventFor(await createLead(userId));
  expect(unsorted).not.toEqual({ event_id: eventId });
  expect(
    (
      await db.query("select id from public.events where user_id = $1 and name = 'Unsorted'", [
        userId,
      ])
    ).rows,
  ).toEqual([{ id: unsorted.event_id }]);
  await db.query('update public.events set event_date = current_date - 6 where id = $1', [eventId]);
  await db.query(
    "insert into public.events(user_id, name, event_date) values ($1, 'Older Expo', current_date - 8), ($1, 'Later Expo', current_date + 7)",
    [userId],
  );
  expect(await eventFor(await createLead(userId))).toEqual({ event_id: eventId });

  const physical = crypto.randomUUID();
  await db.query("select public.tap_register_card($1, $2, $3, 'test')", [
    physical,
    codes[0],
    userId,
  ]);
  expect(await eventFor(physical)).toEqual(unsorted);
});

it('dates the demo event for new and previously seeded local accounts', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  await db.query("update auth.users set created_at = '2000-01-01' where id = $1", [userId]);
  const seed = readFileSync('supabase/seed.sql', 'utf8');
  await db.exec(seed);
  const demo = await db.query<{ id: string }>(
    "select id from public.events where user_id = $1 and name = 'Demo — Plant Hire Expo' and event_date = current_date",
    [userId],
  );
  expect(demo.rows).toHaveLength(1);
  const [{ id: eventId }] = demo.rows as [{ id: string }];
  await db.query('update public.events set event_date = null where id = $1', [eventId]);
  await db.exec(seed);
  const id = await createLead(userId);
  expect((await db.query('select event_id from public.sessions where id = $1', [id])).rows).toEqual(
    [{ event_id: eventId }],
  );
});

it('saves private memory with no pitch and clears a stale generated pitch and queued job', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await createLead(userId);
  const details = {
    prospect_name: 'Ana',
    prospect_company: 'Haulage',
    memorable_info: 'Private note',
  };
  const pending = {
    ...details,
    details_completed_at: null,
    enrichment_status: 'pending',
    enrichment_last_error: null,
    generated_pitch: null,
  };
  expect((await save(id, userId, details)).rows[0]).toMatchObject(pending);
  expect((await db.query('select id from public.jobs where session_id = $1', [id])).rows).toEqual(
    [],
  );

  await save(id, userId, { ...details, custom_problems: 'Late deliveries' }, true);
  await db.query(
    "update public.sessions set enrichment_status = 'completed', generated_pitch = 'Old pitch' where id = $1",
    [id],
  );
  expect((await save(id, userId, details)).rows[0]).toMatchObject(pending);
  expect(
    (await db.query('select status, last_error from public.jobs where session_id = $1', [id])).rows,
  ).toEqual([{ status: 'dead', last_error: 'no_conversation' }]);
});

it('invalidates an already claimed enrichment job when the lead clears its conversation', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await createLead(userId);
  await save(id, userId, { problems: ['Late deliveries'] }, true);
  const { rows } = await db.query<{ id: string }>(
    "update public.jobs set status = 'running', locked_at = now(), locked_by = 'test-worker' where session_id = $1 returning id",
    [id],
  );
  await save(id, userId, {});
  expect(
    (await db.query("select public.restart_job($1, 'test-worker') as restarted", [rows[0]!.id]))
      .rows,
  ).toEqual([{ restarted: false }]);
  expect(
    (await db.query('select status, last_error from public.jobs where session_id = $1', [id])).rows,
  ).toEqual([{ status: 'dead', last_error: 'no_conversation' }]);
});

it('keeps contact details private on a connected card without a topic', async () => {
  const { userId, codes } = await seedFixture(db, { cards: 1 });
  const id = await createLead(userId);
  const code = codes[0]!;
  await bind(id, userId, code);
  const details = {
    prospect_name: 'Ana',
    prospect_phone: '+447700900123',
    memorable_info: 'Private note',
  };
  expect((await save(id, userId, details, true)).rows[0]).toMatchObject({
    ...details,
    details_completed_at: null,
    enrichment_status: 'pending',
    generated_pitch: null,
  });
  expect(
    (await db.query("select id from public.jobs where session_id = $1 and type = 'enrich'", [id]))
      .rows,
  ).toEqual([]);
  expect(await pageGate(code)).toMatchObject({ kind: 'no_details' });
  const page = await resolveCode(code, null);
  expect(page).toMatchObject({ audience: 'owner', sessionId: id });
  for (const value of Object.values(details)) expect(JSON.stringify(page)).not.toContain(value);
  await save(id, userId, { ...details, custom_problems: 'Late deliveries' }, true);
  await db.query("update public.sessions set generated_pitch = 'Old pitch' where id = $1", [id]);
  expect((await save(id, userId, details)).rows[0]).toMatchObject({
    generated_pitch: null,
    details_completed_at: null,
  });
  expect(await pageGate(code)).toMatchObject({ kind: 'no_details' });
});

it('rejects ineligible ownership, screen, voided, and assigned cards', async () => {
  const rep = await seedFixture(db, { cards: 3 });
  const other = await seedFixture(db, { cards: 1 });
  const id = await createLead(rep.userId);
  const second = await createLead(rep.userId);
  const [available, voided, spare] = rep.codes as [string, string, string];
  await db.query("update public.cards set status = 'voided' where code = $1", [voided]);
  await db.query("select public.issue_screen_card($1, 'QQQQQQQQ')", [rep.userId]);
  await expect(bind(id, rep.userId, other.codes[0]!)).rejects.toThrow('card_not_found');
  for (const code of [other.codes[0]!, 'MISSING!']) {
    await expect(bind(crypto.randomUUID(), rep.userId, code)).rejects.toMatchObject({
      code: 'P0002',
      message: 'card_not_found',
    });
  }
  await expect(bind(id, other.userId, other.codes[0]!)).rejects.toThrow('session_not_found');
  await expect(bind(id, rep.userId, voided)).rejects.toThrow('card_voided');
  await expect(bind(id, rep.userId, 'QQQQQQQQ')).rejects.toThrow('physical_card_required');
  await bind(id, rep.userId, available);
  await expect(bind(second, rep.userId, available)).rejects.toThrow('card_already_assigned');
  await expect(bind(id, rep.userId, spare)).rejects.toThrow('lead_has_card');
});

it('lets owners erase card-free leads and purges expired ones without touching stock', async () => {
  const { userId, codes } = await seedFixture(db, { cards: 1 });
  const a = await createLead(userId);
  const b = await createLead(userId);
  const pid = await createLead(userId);
  await db.query(
    "update public.sessions set erasure_requested_at = now() - interval '8 days' where id = $1",
    [pid],
  );
  await expect(db.query('select public.release_card($1, $2)', [a, userId])).rejects.toThrow(
    'card_not_releasable',
  );
  expect(
    (await db.query('select public.delete_session($1, $2) as removed', [a, userId])).rows,
  ).toEqual([{ removed: true }]);
  await db.query('select public.void_session($1, $2)', [b, userId]);
  await db.query('select public.purge_expired_sessions(12)');
  expect(
    (
      await db.query("select id from public.sessions where user_id = $1 and status = 'active'", [
        userId,
      ])
    ).rows,
  ).toEqual([]);
  expect(
    (await db.query('select status from public.cards where code = $1', [codes[0]])).rows,
  ).toEqual([{ status: 'available' }]);
  expect(
    (
      await db.query(
        "select has_function_privilege('authenticated', 'public.create_rep_lead(uuid,uuid)', 'EXECUTE') as allowed",
      )
    ).rows,
  ).toEqual([{ allowed: false }]);
});
