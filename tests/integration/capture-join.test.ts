import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);
afterAll(async () => {
  await db?.close();
});

async function start(owner: string) {
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, owner]);
  return id;
}

async function save(
  id: string,
  owner: string,
  details: unknown,
  join?: string,
  token = crypto.randomUUID(),
) {
  const { rows } = await db.query<{ result: Record<string, unknown> }>(
    'select save_captured_details($1,$2,$3,false,0,$4,$5) as result',
    [id, owner, JSON.stringify(details), token, join ?? null],
  );
  return rows[0]?.result;
}

it('offers a duplicate before creating a second lead and joins once after a lost response', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId);
  const two = await start(userId);
  const original = {
    prospect_email: 'sarah@acme.test',
    prospect_name: 'Sarah Lee',
    memorable_info: 'First conversation',
    problems: ['Hiring'],
  };
  await save(one, userId, original);
  await db.query('update sessions set followup_sent_at = now() where id = $1', [one]);

  const detail = {
    ...original,
    prospect_name: 'Sarah L.',
    prospect_phone: '+447700900123',
    memorable_info: 'From the second chat',
    problems: ['Pricing'],
  };
  expect(await save(two, userId, detail)).toEqual({ duplicate: { id: one, name: 'Sarah Lee' } });
  expect((await db.query('select details_revision from sessions where id=$1', [two])).rows).toEqual(
    [{ details_revision: 0 }],
  );

  const token = crypto.randomUUID();
  expect(await save(two, userId, detail, one, token)).toEqual({ joinedId: one });
  expect(await save(two, userId, detail, one, token)).toEqual({ joinedId: one });
  const { rows } = await db.query(
    'select id, prospect_name, prospect_phone, memorable_info, problems, followup_sent_at is not null as sent from sessions where user_id=$1',
    [userId],
  );
  expect(rows).toEqual([
    {
      id: one,
      prospect_name: 'Sarah Lee',
      prospect_phone: '+447700900123',
      memorable_info: 'First conversation\n\nFrom the second chat',
      problems: ['Hiring', 'Pricing'],
      sent: true,
    },
  ]);
  expect(
    (await db.query('select details from joined_lead_captures where session_id=$1', [one])).rows,
  ).toEqual([{ details: detail }]);
  await db.query('delete from sessions where id=$1', [one]);
  expect(
    (await db.query('select details from joined_lead_captures where session_id=$1', [one])).rows,
  ).toEqual([]);
});

it('persists a nameless LinkedIn capture once and adds an email to the same lead', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await start(userId);
  const linkedin_url = 'https://www.linkedin.com/in/example-badge-413';
  const token = crypto.randomUUID();
  const first = { linkedin_url };
  const expected = { id, linkedin_url, prospect_name: null, details_revision: 1 };
  expect(await save(id, userId, first, undefined, token)).toMatchObject({ session: expected });
  expect(await save(id, userId, first, undefined, token)).toMatchObject({ session: expected });
  const prospect_email = 'attendee@example.test';
  await db.query('select save_captured_details($1,$2,$3,false,1,$4)', [
    id,
    userId,
    JSON.stringify({ ...first, prospect_email, capture_email_reviewed: true }),
    crypto.randomUUID(),
  ]);
  expect(
    (
      await db.query(
        'select id, linkedin_url, prospect_name, prospect_email, details_revision from sessions where user_id = $1',
        [userId],
      )
    ).rows,
  ).toEqual([{ ...expected, prospect_email, details_revision: 2 }]);
});

it('only matches within the rep and refuses a stale join after the target email changes', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const other = await seedFixture(db, { cards: 0 });
  const one = await start(userId);
  const two = await start(userId);
  const foreign = await start(other.userId);
  const details = { prospect_email: 'sam@acme.test', prospect_name: 'Sam Day' };
  await save(one, userId, details);
  expect(await save(foreign, other.userId, details)).toHaveProperty('session');
  await db.query("update sessions set prospect_email='updated@acme.test' where id=$1", [one]);
  await expect(save(two, userId, details, one)).rejects.toThrow('capture_match_changed');
  expect(await save(two, userId, details)).toHaveProperty('session');
});

it('records an affirmative handover and clears its timestamp when the rep changes the address', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await start(userId);
  const details = {
    prospect_name: 'Sam Day',
    prospect_email: 'sam@acme.test',
    capture_email_shared: true,
  };
  expect(await save(id, userId, details)).toHaveProperty(
    'session.capture_email_shared_at',
    expect.any(String),
  );
  await db.query("update sessions set prospect_email = 'different@acme.test' where id=$1", [id]);
  expect(
    (await db.query('select capture_email_shared_at from sessions where id=$1', [id])).rows,
  ).toEqual([{ capture_email_shared_at: null }]);
});

it('offers a duplicate when the phone reads a previously synced photo-only capture', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const known = await start(userId);
  const unread = await start(userId);
  const details = { prospect_name: 'Sam Day', prospect_email: 'sam@acme.test' };
  await save(known, userId, details);
  await save(unread, userId, {});
  const payload = [unread, userId, JSON.stringify(details), crypto.randomUUID(), null];
  expect(
    (await db.query('select save_captured_details($1,$2,$3,false,1,$4,$5) as result', payload))
      .rows,
  ).toEqual([{ result: { duplicate: { id: known, name: 'Sam Day' } } }]);
  payload[4] = known;
  expect(
    (await db.query('select save_captured_details($1,$2,$3,false,1,$4,$5) as result', payload))
      .rows,
  ).toEqual([{ result: { joinedId: known } }]);
});

it.each<[string, string]>([
  [
    'joined_lead_captures',
    "insert into joined_lead_captures values (gen_random_uuid(), $1, gen_random_uuid(), now(), null, '{}')",
  ],
  [
    'bookings',
    "insert into bookings (session_id, provider_event_id, status) values ($1, gen_random_uuid()::text, 'cancelled')",
  ],
  [
    'followup_drafts',
    "insert into followup_drafts (session_id, channel, draft_text) values ($1, 'email', 'Example')",
  ],
  [
    'followup_draft_versions',
    `with draft as (
       insert into followup_drafts (session_id, channel, draft_text) values ($2, 'email', 'Example') returning id
     )
     insert into followup_draft_versions (session_id, draft_id, channel, origin, body, gate_status)
     select $1, id, 'email', 'own', 'Example', 'unchecked' from draft`,
  ],
  [
    'followup_events',
    "insert into followup_events (session_id, kind) values ($1, 'marked_replied')",
  ],
  [
    'followup_reminders',
    `with draft as (
       insert into followup_drafts (session_id, channel, draft_text) values ($2, 'email', 'Example') returning id
     ), version as (
       insert into followup_draft_versions (session_id, draft_id, channel, origin, body, gate_status)
       select $2, id, 'email', 'own', 'Example', 'unchecked' from draft returning id
     )
     insert into followup_reminders (session_id, user_id, draft_version_id, channel, due_at, timezone)
     select s.id, s.user_id, version.id, 'email', now(), 'UTC' from version, sessions s where s.id=$1`,
  ],
  [
    'autopilot_sends',
    "insert into autopilot_sends (session_id, user_id, kind, state, reason) select id, user_id, 'first', 'held', 'no_email' from sessions where id=$1",
  ],
  [
    'autopilot_events',
    "insert into autopilot_events (session_id, user_id, kind) select id, user_id, 'booked' from sessions where id=$1",
  ],
  [
    'prospect_requests',
    "insert into prospect_requests (session_id, kind, channel, contact_value, consent_version, requester_token_hash) values ($1, 'details', 'email', 'sam@example.test', 'v1', repeat('a', 64))",
  ],
  ['shared contact', 'update sessions set capture_email_shared_at=now() where id=$1'],
  ...(['session_id', 'source_session_id'] as const).map<[string, string]>((column) => [
    `card_leads.${column}`,
    `insert into card_leads (user_id, card_id, name, email, consent_version, ${column})
     select c.user_id, c.id, 'Sam Day', 'sam@acme.test', 'v1', s.id
     from sessions s join cards c on c.user_id=s.user_id where s.id=$1`,
  ]),
])('keeps both leads when %s holds source history', async (_table, history) => {
  const { userId } = await seedFixture(db, { cards: 1 });
  const target = await start(userId);
  const source = await start(userId);
  const details = { prospect_name: 'Sam Day', prospect_email: 'sam@acme.test' };
  await save(target, userId, details);
  expect(await save(source, userId, details)).toHaveProperty('duplicate');
  await db.query(history, history.includes('$2') ? [source, target] : [source]);
  await expect(save(source, userId, details, target)).rejects.toThrow('capture_match_changed');
  expect(
    (await db.query('select id from sessions where id = any($1)', [[source, target]])).rows,
  ).toHaveLength(2);
});

it.each([
  { linkedin_url: 'https://www.linkedin.com/company/example' },
  { linkedin_url: '' },
  { linkedin_url: 'https://www.linkedin.com/in/example/details' },
  { prospect_email: ' ' },
  { prospect_phone: 'ext. 12' },
])('offers nothing for a shared weak key %j', async (key) => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId);
  const two = await start(userId);
  await save(one, userId, { prospect_name: 'Person One', ...key });
  expect(await save(two, userId, { prospect_name: 'Person Two', ...key })).toHaveProperty(
    'session',
  );
});

it('offers a match when a previously named lead gets its first contact key', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const existing = await start(userId);
  const named = await start(userId);
  const details = { prospect_name: 'Sam Day', prospect_email: 'sam@acme.test' };
  await save(existing, userId, details);
  await save(named, userId, { prospect_name: 'Sam' });
  const token = crypto.randomUUID();
  const args = [named, userId, JSON.stringify(details), token, null];
  const query = 'select save_captured_details($1,$2,$3,false,1,$4,$5) as result';
  expect((await db.query(query, args)).rows).toEqual([
    { result: { duplicate: { id: existing, name: 'Sam Day' } } },
  ]);
  args[4] = existing;
  expect((await db.query(query, args)).rows).toEqual([{ result: { joinedId: existing } }]);
});

it('offers nothing if more than one live lead has the contact key', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const known = await start(userId);
  const legacy = await start(userId);
  const source = await start(userId);
  const details = { prospect_name: 'Sam Day', prospect_email: 'sam@acme.test' };
  await save(known, userId, details);
  await db.query("update sessions set prospect_email='sam@acme.test' where id=$1", [legacy]);
  expect(await save(source, userId, details)).toHaveProperty('session');
});
