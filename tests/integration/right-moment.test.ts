import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBudget } from '@/lib/jobs/budget';
import { runNext } from '@/lib/jobs/runner';
import { createNotifyBookingHandler } from '@/lib/notify/booking';
import { createTestDb, seedFixture, type Fixture, type TestDb } from './harness';
import { pgliteJobStore } from './job-store';

let db: TestDb;
let rep: Fixture;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  rep = await seedFixture(db, { cards: 0 });
});
afterAll(async () => db?.close());

async function lead(savedMinutes = 60, owner = rep) {
  const session = crypto.randomUUID();
  await db.query(
    `insert into sessions (id, user_id, event_id, event_sequence_number, colour_tag, registered_by,
       registered_at, details_revision, details_completed_at, prospect_email, first_viewed_at)
     values ($1, $2, $3, 1, 'Blue', 'rep', clock_timestamp() - interval '2 hours',
       1, clock_timestamp() - $4 * interval '1 minute', 'prospect@example.test',
       clock_timestamp() - interval '1 hour')`,
    [session, owner.userId, owner.eventId, savedMinutes],
  );
  return session;
}
const record = (id: string, type: 'booking_opened' | 'page_returned') =>
  db.query('select record_right_moment($1, $2)', [id, type]);
const events = async (id: string, type: string) =>
  (
    await db.query('select meta from session_events where session_id = $1 and type = $2', [
      id,
      type,
    ])
  ).rows;
const bookings = async (id: string) =>
  (
    await db.query<{ id: string; delay: boolean }>(
      `select id, run_after = (payload->>'opened_at')::timestamptz + interval '15 minutes' as delay
       from jobs where session_id = $1 and type = 'notify_booking'`,
      [id],
    )
  ).rows;
async function ready(id: string) {
  await record(id, 'booking_opened');
  const [job] = await bookings(id);
  await db.query(
    `update jobs set status = 'running', locked_by = 'test',
      payload = jsonb_build_object('opened_at', clock_timestamp() - interval '15 minutes')
      where id = $1`,
    [job!.id],
  );
  return job!.id;
}
const claim = async (job: string) =>
  (
    await db.query<{ allowed: boolean }>("select claim_right_moment_alert($1, 'test') as allowed", [
      job,
    ])
  ).rows[0]!.allowed;

describe('return and booking records', () => {
  it('checks the 30-minute save boundary before recording a return or queuing a booking alert', async () => {
    const early = await lead(29.95);
    await record(early, 'page_returned');
    await record(early, 'booking_opened');
    expect(await events(early, 'page_returned')).toEqual([]);
    expect(await events(early, 'booking_opened')).toEqual([{ meta: null }]);
    expect(await bookings(early)).toEqual([]);

    const mature = await lead(30);
    await record(mature, 'page_returned');
    await record(mature, 'booking_opened');
    expect(await events(mature, 'page_returned')).toEqual([{ meta: null }]);
    expect(await bookings(mature)).toEqual([{ id: expect.any(String), delay: true }]);

    const edited = await lead(0);
    await db.query(
      "insert into session_events (session_id, type, occurred_at) values ($1, 'details_saved', now() - interval '30 minutes')",
      [edited],
    );
    await record(edited, 'page_returned');
    expect(await events(edited, 'page_returned')).toHaveLength(1);
  });

  it('groups refreshes and simultaneous requests, and accepts another return after 30 minutes', async () => {
    const id = await lead();
    await db.transaction(async (tx) => {
      await tx.query("select record_right_moment($1, 'page_returned')", [id]);
      const lock = await tx.query(
        `select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
          and granted and objid::bigint = (hashtextextended('session:' || $1::text, 0) & 4294967295)`,
        [id],
      );
      expect(lock.rows).toHaveLength(1);
    });
    await Promise.all(Array.from({ length: 6 }, () => record(id, 'page_returned')));
    expect(await events(id, 'page_returned')).toEqual([{ meta: null }]);
    await db.query(
      "update session_events set occurred_at = clock_timestamp() - interval '29 minutes 57 seconds' where session_id = $1",
      [id],
    );
    await record(id, 'page_returned');
    expect(await events(id, 'page_returned')).toHaveLength(1);
    await db.query(
      "update session_events set occurred_at = clock_timestamp() - interval '30 minutes' where session_id = $1",
      [id],
    );
    await record(id, 'page_returned');
    expect(await events(id, 'page_returned')).toHaveLength(2);
  });

  it('queues one booking job, including after it finishes, and cascades both records on deletion', async () => {
    const id = await lead();
    await record(id, 'page_returned');
    await Promise.all(Array.from({ length: 6 }, () => record(id, 'booking_opened')));
    const jobs = await bookings(id);
    expect(jobs).toHaveLength(1);
    await db.query("update jobs set status = 'succeeded' where id = $1", [jobs[0]!.id]);
    await record(id, 'booking_opened');
    expect(await bookings(id)).toEqual(jobs);

    await db.query('select delete_session($1, $2)', [id, rep.userId]);
    expect(await bookings(id)).toEqual([]);
    expect(await events(id, 'page_returned')).toEqual([]);
    expect(await events(id, 'booking_opened')).toEqual([]);
  });

  it('restricts new RPCs to the service role', async () => {
    const sql = `select has_function_privilege($1, 'public.record_right_moment(uuid,text)', 'execute') as record,
       has_function_privilege($1, 'public.claim_right_moment_alert(uuid,text)', 'execute') as claim`;
    for (const role of ['anon', 'authenticated']) {
      expect((await db.query(sql, [role])).rows).toEqual([{ record: false, claim: false }]);
    }
    expect((await db.query(sql, ['service_role'])).rows).toEqual([{ record: true, claim: true }]);
  });
});

describe('booking dispatch', () => {
  it.each([
    [
      'a confirmed booking',
      "insert into bookings(session_id, provider_event_id, status) values ($1, 'synthetic', 'confirmed')",
    ],
    ['pending erasure', 'update sessions set erasure_requested_at = now() where id = $1'],
    ['a reply', "update sessions set followup_outcome = 'replied' where id = $1"],
    ['met in person', "update sessions set followup_outcome = 'met_in_person' where id = $1"],
    ['a closed lead', "update sessions set followup_outcome = 'dropped' where id = $1"],
    [
      'a later follow-up',
      "insert into followup_events(session_id, kind, backfilled) values ($1, 'marked_sent', true)",
    ],
    ['no contact', 'update sessions set prospect_email = null where id = $1'],
    ['an inactive lead', "update sessions set status = 'voided' where id = $1"],
  ])('rechecks %s before reusing a reservation', async (_label, sql) => {
    const id = await lead();
    const job = await ready(id);
    expect(await claim(job)).toBe(true);
    await db.query(sql, [id]);
    expect(await claim(job)).toBe(false);
  });

  it('enforces the delay and rep setting before consuming a slot', async () => {
    const job = await ready(await lead());
    await db.query(
      "update jobs set payload = jsonb_build_object('opened_at', now()) where id = $1",
      [job],
    );
    expect(await claim(job)).toBe(false);
    await db.query(
      "update jobs set payload = jsonb_build_object('opened_at', now() - interval '15 minutes') where id = $1",
      [job],
    );
    await db.query('update profiles set notify_booking_enabled = false where id = $1', [
      rep.userId,
    ]);
    expect(await claim(job)).toBe(false);
    await db.query('update profiles set notify_booking_enabled = true where id = $1', [rep.userId]);
    expect(await claim(job)).toBe(true);
    await db.query('update profiles set notify_booking_enabled = false where id = $1', [
      rep.userId,
    ]);
    expect(await claim(job)).toBe(false);
  });

  it('retries the same job and provider key after a failed send with the daily cap full', async () => {
    const id = await lead();
    const job = await ready(id);
    await db.query(
      'update profiles set notify_booking_dispatches = array[now(), now()] where id = $1',
      [rep.userId],
    );
    await db.query("update jobs set status = 'queued', run_after = now() where id = $1", [job]);
    const keys: string[] = [];
    const handler = createNotifyBookingHandler({
      load: async () => ({ to: 'rep@example.test', name: 'Sam', topics: [], timezone: 'UTC' }),
      claim: (job) => claim(job.id),
      async send(email) {
        keys.push(email.idempotencyKey);
        if (keys.length === 1) throw new Error('test send failure');
        return 'sent';
      },
      appUrl: 'https://app.example',
    });
    const run = () =>
      runNext({
        store: pgliteJobStore(db),
        handlers: { notify_booking: handler },
        worker: 'test',
        budget: createBudget(60_000),
        random: () => 0,
        alert: () => {},
      });

    expect(await run()).toMatchObject({ kind: 'retrying', jobId: job });
    await db.query('update jobs set run_after = now() where id = $1', [job]);
    expect(await run()).toMatchObject({ kind: 'succeeded', jobId: job });
    expect(keys).toEqual([`notify_booking:${id}`, `notify_booking:${id}`]);
    expect(
      (
        await db.query(
          'select cardinality(notify_booking_dispatches) as used from profiles where id = $1',
          [rep.userId],
        )
      ).rows,
    ).toEqual([{ used: 3 }]);
  });

  it('does not retry after the provider key expires', async () => {
    const job = await ready(await lead());
    expect(await claim(job)).toBe(true);
    await db.query(
      `update jobs set payload = payload || jsonb_build_object('alert_reserved_at', now() - interval '24 hours')
        where id = $1`,
      [job],
    );
    expect(await claim(job)).toBe(false);
  });

  it.each(['sending', 'sent'])(
    'skips when Autopilot is %s after a booking click',
    async (state) => {
      const id = await lead();
      const job = await ready(id);
      await db.query(
        `insert into autopilot_sends (session_id, user_id, kind, state, sending_at, sent_at)
       values ($1, $2, 'first', $3, now() - interval '16 minutes', case when $3 = 'sent' then now() end)`,
        [id, rep.userId, state],
      );
      expect(await claim(job)).toBe(false);
    },
  );

  it.each(['Pacific/Auckland', 'America/Los_Angeles'])(
    'caps dispatch per rep-local day in %s, even after a lead is erased',
    async (zone) => {
      // An alert just before the current local midnight belongs to yesterday.
      await db.query(
        `update profiles set timezone = $2, notify_booking_dispatches = array[
           (date_trunc('day', now() at time zone $2) at time zone $2) - interval '1 second'
         ] where id = $1`,
        [rep.userId, zone],
      );
      const ids = await Promise.all(Array.from({ length: 4 }, () => lead()));
      const jobs = await Promise.all(ids.map(ready));
      const claims = await Promise.all(jobs.map(claim));
      expect(claims.filter(Boolean)).toHaveLength(3);
      await db.query('select delete_session($1, $2)', [ids[claims.indexOf(true)], rep.userId]);
      expect(await claim(await ready(await lead()))).toBe(false);
    },
  );
});

async function tap(id: string, minutesAfterSave: number) {
  await db.query(
    `update sessions set first_viewed_at = details_completed_at + $2 * interval '1 minute' where id = $1`,
    [id, minutesAfterSave],
  );
  const result = await db.query<{ id: string }>(
    `insert into jobs(type, session_id, user_id, status, locked_by)
     values ('notify_tap', $1, $2, 'running', 'test') returning id`,
    [id, rep.userId],
  );
  return result.rows[0]!.id;
}

it('suppresses first taps before 30 minutes, keeping the 30-minute edge', async () => {
  expect(await claim(await tap(await lead(), 29.99))).toBe(false);
  expect(await claim(await tap(await lead(), 30))).toBe(true);
});

it.each([true, false])(
  'sends only one alert from the same visit (tap first: %s)',
  async (tapFirst) => {
    const id = await lead();
    const tapJob = await tap(id, 45);
    if (tapFirst) expect(await claim(tapJob)).toBe(true);
    const bookingJob = await ready(id);
    if (!tapFirst) expect(await claim(tapJob)).toBe(false);
    expect(await claim(bookingJob)).toBe(!tapFirst);
  },
);
