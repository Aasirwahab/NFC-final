import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';
import { decide } from '@/lib/autopilot/decide';
import { baseFacts } from '../helpers/autopilot';
import { OfflineIdb } from '../helpers/offline-idb';
import { createOfflineStore } from '@/lib/offline/store';
import { runSync, SyncFailure } from '@/lib/offline/sync';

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
it.each(['customer@example.com', 'alex+tom@example.com'])(
  'holds unrelated callback %s for Tom Smith',
  (email) => {
    const facts = baseFacts({
      send: null,
      session: {
        prospect_email: null,
        prospect_submitted_email: email,
        prospect_consent_at: '2027-01-11T10:00:00Z',
        callback_requested: true,
      },
    });
    expect(
      decide('first', facts, {
        now: Date.parse('2027-01-12T10:00:00Z'),
        approved: false,
        seesReplies: false,
      }).action,
    ).toBe('hold');
  },
);
it('preserves an edited summary or blocks the merge', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId),
    two = await start(userId);
  const details = {
    prospect_name: 'Alice Cooper',
    prospect_email: 'alice@acme.test',
    problems: ['Hiring'],
  };
  await save(one, userId, details);
  await save(two, userId, { prospect_name: 'Alice Cooper', problems: ['Hiring'] });
  expect(
    (
      await db.query("select save_needs_summary($1,$2,1,null,'next','Book call') as result", [
        two,
        userId,
      ])
    ).rows,
  ).toEqual([{ result: 'saved' }]);
  try {
    await db.query('select save_captured_details($1,$2,$3,false,1,$4,$5) as result', [
      two,
      userId,
      JSON.stringify(details),
      crypto.randomUUID(),
      one,
    ]);
  } catch (error) {
    if (!String(error).includes('capture_match_changed')) throw error;
  }
  const { rows } = await db.query(
    "select needs_summary->>'next' as note from sessions where user_id=$1 union all select details->'needs_summary'->>'next' as note from joined_lead_captures where source_id=$2",
    [userId, two],
  );
  expect(rows).toContainEqual({ note: 'Book call' });
});
it('does not change original CRM meeting topics after a second meeting', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId),
    two = await start(userId);
  const details = {
    prospect_name: 'Sarah Lee',
    prospect_email: 'sarah@acme.test',
    capture_email_reviewed: true,
    problems: ['Hiring'],
  };
  await save(one, userId, details);
  await save(two, userId, { ...details, problems: ['Pricing'] }, one);
  const three = await start(userId);
  await save(three, userId, { ...details, problems: ['Support'] }, one);
  const result = await db.query<{ meetings: { id: string; topics: string[] }[] }>(
    "select crm_facts($1,$2,now(),true)->'meetings' as meetings",
    [userId, one],
  );
  expect(result.rows[0]?.meetings.find((m) => m.id === one)?.topics).toEqual(['Hiring']);
  expect(result.rows[0]?.meetings.find((m) => m.id === two)?.topics).toEqual(['Pricing']);
  expect(result.rows[0]?.meetings.find((m) => m.id === three)?.topics).toEqual(['Support']);
});
it('does not consume a new manual booking for an old meeting', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId);
  await save(one, userId, {
    prospect_name: 'Sarah Lee',
    prospect_email: 'sarah@acme.test',
    problems: ['Hiring'],
  });
  await db.query(
    "update auth.users set email='rep@example.test',email_confirmed_at=now() where id=$1",
    [userId],
  );
  await db.query(
    "insert into bookings(session_id,provider,provider_event_id,status) values($1,'manual','today','confirmed')",
    [one],
  );
  await db.query(
    "select record_booking('old','confirmed',null,now()-interval '90 days','sarah@acme.test','Sarah Lee',null,'rep@example.test')",
  );
  expect(
    (
      await db.query("select provider from bookings where session_id=$1 and status='confirmed'", [
        one,
      ])
    ).rows,
  ).toEqual([{ provider: 'manual' }]);
});
it('keeps cancellation after replay of identical creation', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const one = await start(userId);
  for (const status of ['confirmed', 'cancelled', 'confirmed']) {
    await db.query(
      "select record_booking('review-uid',$1,$2,'2027-01-10T12:00:00Z', 'sarah@acme.test','Sarah Lee',null)",
      [status, one],
    );
  }
  expect((await db.query('select status from bookings where session_id=$1', [one])).rows).toEqual([
    { status: 'cancelled' },
  ]);
  expect(
    (
      await db.query(
        "select type from session_events where session_id=$1 and type='booking_created'",
        [one],
      )
    ).rows,
  ).toHaveLength(1);
});
it('keeps the replacement active if the original creation is replayed', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await start(userId);
  const deliver = (uid: string, from: string | null) =>
    db.query("select record_booking($1,'confirmed',$2,now()+interval '1 day',null,null,$3)", [
      uid,
      id,
      from,
    ]);
  await deliver('before', null);
  await deliver('after', 'before');
  await deliver('before', null);
  expect(
    (
      await db.query(
        'select provider_event_id,status from bookings where session_id=$1 order by provider_event_id',
        [id],
      )
    ).rows,
  ).toEqual([
    { provider_event_id: 'after', status: 'confirmed' },
    { provider_event_id: 'before', status: 'rescheduled' },
  ]);
});
it('never submits a second edit to a source deleted by a successful join', async () => {
  const idb = new OfflineIdb();
  const store = createOfflineStore(() => idb.factory);
  const id = crypto.randomUUID(),
    owner = 'alice',
    target = crypto.randomUUID();
  const initial = {
    id,
    owner,
    captured_at: new Date().toISOString(),
    fields: { prospect_name: 'Sarah', capture_run: true as const, join_capture: target },
    photos: [],
  };
  await store.putDraft(initial);
  const calls: string[] = [];
  await runSync({
    store,
    transport: {
      account: async () => owner,
      create: async () => {},
      save: async (draft) => {
        calls.push(draft.id);
        if (calls.length > 1) throw new SyncFailure(404, 'session_not_found');
        await store.putDraft({
          ...initial,
          revision: draft.revision,
          fields: { ...initial.fields, prospect_name: 'Sarah Lee' },
        });
        return { revision: 1, joinedId: target };
      },
    },
  });
  expect(calls.filter((c) => c === id)).toHaveLength(1);
});
it('saves a name and phone on a card without requiring a topic', async () => {
  const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
  const id = crypto.randomUUID();
  await db.query("select register_card($1,$2,$3,$4,'Rep',null)", [id, codes[0], eventId, userId]);
  await db.query('select save_reviewed_session_details($1,$2,$3,false)', [
    id,
    userId,
    JSON.stringify({ prospect_name: 'Sarah Lee', prospect_phone: '+447700900123', problems: [] }),
  ]);
  expect((await db.query('select prospect_name from sessions where id=$1', [id])).rows).toEqual([
    { prospect_name: 'Sarah Lee' },
  ]);
});
it('keeps a personal address held when the visitor only requested a copy', async () => {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = await start(userId);
  const email = 'tom.smith@gmail.com';
  await save(id, userId, {
    prospect_name: 'Tom Smith',
    prospect_email: email,
    problems: ['Hiring'],
  });
  const page = await db.query<{ code: string }>('select ensure_lead_page($1,$2) as code', [
    id,
    userId,
  ]);
  const proof = 'c'.repeat(64);
  await db.query('update sessions set prospect_visit_token_hash=$2 where id=$1', [id, proof]);
  const read = async () => {
    const result = await db.query<{ s: import('@/lib/autopilot/types').Facts['session'] }>(
      "select autopilot_facts($1,$2,'first')->'session' as s",
      [id, userId],
    );
    const s = result.rows[0]!.s;
    return decide('first', baseFacts({ session: s, send: null }), {
      now: Date.now(),
      approved: false,
      seesReplies: false,
    });
  };
  expect((await read()).action).toBe('hold');
  const res = await db.query(
    "select save_page_contact($1,$2,$3,$4,$5,null,false,$6,'offer-copy-2026-12-24',false,null,'email',null,null)->>'status' as state",
    [page.rows[0]!.code, userId, id, 'a'.repeat(64), proof, email],
  );
  expect(res.rows).toEqual([{ state: 'saved' }]);
  expect((await read()).action).toBe('hold');
});
