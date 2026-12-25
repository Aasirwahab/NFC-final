import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function register() {
  const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
  const sessionId = crypto.randomUUID();
  await db.query('select public.register_card($1, $2, $3, $4, $5, null)', [
    sessionId,
    codes[0],
    eventId,
    userId,
    'Rep',
  ]);
  return { sessionId, userId };
}

const book = (uid: string, session: string | null, from: string | null, status = 'confirmed') =>
  db.query(
    `select public.record_booking($1, $2, $3, now(), 'visitor@example.com', 'Visitor', $4)`,
    [uid, status, session, from],
  );
const bookings = async (uid: string) =>
  (
    await db.query<{ session_id: string | null; prospect_email: string | null }>(
      'select session_id, prospect_email from public.bookings where provider_event_id = $1',
      [uid],
    )
  ).rows;
const erase = (sessionId: string, userId: string) =>
  db.query('select public.delete_session($1, $2)', [sessionId, userId]);

describe('a reschedule with a new UID and no session metadata', () => {
  it('inherits the original session link, so erasing the session removes it', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await book(first, sessionId, null);
    await book(second, null, first);
    expect(await bookings(second)).toEqual([
      { session_id: sessionId, prospect_email: 'visitor@example.com' },
    ]);
    await erase(sessionId, userId);
    expect(await bookings(first)).toEqual([]);
    expect(await bookings(second)).toEqual([]);
    // A late update to the replacement keeps no attendee either.
    await book(second, null, first, 'cancelled');
    expect(await bookings(second)).toEqual([{ session_id: null, prospect_email: null }]);
  });

  it('is stored without the attendee when the erasure committed first', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await book(first, sessionId, null);
    await erase(sessionId, userId);
    await book(second, null, first);
    expect(await bookings(second)).toEqual([{ session_id: null, prospect_email: null }]);
  });
});

describe('a reschedule that arrives before the booking it replaces', () => {
  it('is linked when the original is recorded, and erased with the session', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const third = crypto.randomUUID();
    await book(third, null, second);
    await book(second, null, first);
    expect(await bookings(second)).toEqual([
      { session_id: null, prospect_email: 'visitor@example.com' },
    ]);
    await book(first, sessionId, null);
    for (const uid of [second, third]) {
      expect(await bookings(uid)).toEqual([
        { session_id: sessionId, prospect_email: 'visitor@example.com' },
      ]);
    }
    await erase(sessionId, userId);
    for (const uid of [first, second, third]) expect(await bookings(uid)).toEqual([]);
  });

  it('is scrubbed with its tombstone when the session is erased while it is still unlinked', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await book(first, sessionId, null);
    // A row the link missed: unlinked, pointing at the original.
    await db.query(
      `insert into public.bookings(provider_event_id, prospect_email, prospect_name, status, rescheduled_from_uid)
       values ($1, 'visitor@example.com', 'Visitor', 'confirmed', $2)`,
      [second, first],
    );
    await erase(sessionId, userId);
    expect(await bookings(second)).toEqual([{ session_id: null, prospect_email: null }]);
    await book(second, null, null, 'cancelled');
    expect(await bookings(second)).toEqual([{ session_id: null, prospect_email: null }]);
  });

  it('is scrubbed when the original it points at was already erased', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await book(second, null, first);
    await book(first, sessionId, null);
    await erase(sessionId, userId);
    await book(first, null, null, 'cancelled');
    expect(await bookings(first)).toEqual([{ session_id: null, prospect_email: null }]);
    expect(await bookings(second)).toEqual([]);
  });
});

describe('purge backstop for racing Cal.com deliveries', () => {
  const insertUnlinked = (uid: string, from: string) =>
    db.query(
      `insert into public.bookings(provider_event_id, prospect_email, prospect_name, status, rescheduled_from_uid)
       values ($1, 'visitor@example.com', 'Visitor', 'confirmed', $2)`,
      [uid, from],
    );

  it('scrubs unlinked replacements that point at an erased booking, down the chain', async () => {
    const { sessionId, userId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const third = crypto.randomUUID();
    await book(first, sessionId, null);
    await erase(sessionId, userId);
    await insertUnlinked(second, first);
    await insertUnlinked(third, second);
    await db.query('select public.purge_expired_sessions(12)');
    for (const uid of [second, third]) {
      expect(await bookings(uid)).toEqual([{ session_id: null, prospect_email: null }]);
    }
  });

  it('never changes a booking link: linking is left to record_booking', async () => {
    const { sessionId } = await register();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    await book(first, sessionId, null);
    await insertUnlinked(second, first);
    await db.query('select public.purge_expired_sessions(12)');
    expect((await bookings(second))[0]!.session_id).toBeNull();
  });

  it('scrubs legacy unlinked bookings once the meeting is a week past, and only then', async () => {
    // The shape before this migration: the old RPC, no rescheduled_from_uid.
    const old = await createTestDb('20261209097000');
    try {
      const { userId, eventId, codes } = await seedFixture(old, { cards: 1 });
      const sessionId = crypto.randomUUID();
      await old.query('select public.register_card($1, $2, $3, $4, $5, null)', [
        sessionId,
        codes[0],
        eventId,
        userId,
        'Rep',
      ]);
      const uid = () => crypto.randomUUID();
      const first = uid();
      const past = uid(); // Codex's scenario: a metadata-free replacement of an erased booking
      const upcoming = uid(); // a legitimate general-link booking, created long ago
      const recent = uid();
      const rec = (u: string, session: string | null, from: string | null) =>
        old.query(
          `select public.record_booking($1, 'confirmed', $2, now(), 'visitor@example.com', 'Visitor', $3)`,
          [u, session, from],
        );
      await rec(first, sessionId, null);
      await rec(past, null, first);
      await rec(upcoming, null, null);
      await rec(recent, null, null);
      const setTimes = (u: string, startsDays: number) =>
        old.query(
          `update public.bookings set starts_at = now() + make_interval(days => $2),
                  created_at = now() - interval '20 days' where provider_event_id = $1`,
          [u, startsDays],
        );
      await setTimes(past, -8);
      await setTimes(upcoming, 3);
      await setTimes(recent, -2);
      for (const f of [
        '20261209097000_erasure_review_fixes.sql',
        '20261209097500_bookings_rescheduled_index.sql',
      ]) {
        await old.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
      }
      // Recorded after the migration: never a legacy row, however old it gets.
      const fresh = uid();
      const freshPast = uid();
      for (const u of [fresh, freshPast]) {
        await old.query(
          `select public.record_booking($1, 'confirmed', null, now(), 'new@example.com', 'New', null)`,
          [u],
        );
      }
      await old.query(
        `update public.bookings set starts_at = now() + interval '3 days', created_at = now() - interval '9 days' where provider_event_id = $1`,
        [fresh],
      );
      await old.query(
        `update public.bookings set starts_at = now() - interval '9 days', created_at = now() - interval '12 days' where provider_event_id = $1`,
        [freshPast],
      );
      await old.query('select public.delete_session($1, $2)', [sessionId, userId]);
      await old.query('select public.purge_expired_sessions(12)');
      const pii = async (u: string) =>
        (
          await old.query<{ e: string | null }>(
            'select prospect_email as e from public.bookings where provider_event_id = $1',
            [u],
          )
        ).rows[0]!.e;
      expect(await pii(past)).toBeNull(); // legacy, meeting over by 8 days
      expect(await pii(upcoming)).toBe('visitor@example.com'); // legacy, upcoming
      expect(await pii(recent)).toBe('visitor@example.com'); // legacy, meeting 2 days ago
      expect(await pii(fresh)).toBe('new@example.com'); // new general-link booking, 9 days old
      expect(await pii(freshPast)).toBe('new@example.com'); // new rows are not legacy
    } finally {
      await old.close();
    }
  });

  it('keeps a session that has a confirmed booking even when it is old enough', async () => {
    const { sessionId } = await register();
    await book(crypto.randomUUID(), sessionId, null);
    await db.query(
      "update public.sessions set updated_at = now() - interval '2 years', registered_at = now() - interval '2 years' where id = $1",
      [sessionId],
    );
    await db.query('select public.purge_expired_sessions(12)');
    expect(
      (await db.query('select 1 from public.sessions where id = $1', [sessionId])).rows,
    ).toHaveLength(1);
  });
});

describe('late work for a session pending removal', () => {
  const pend = (id: string) =>
    db.query('update public.sessions set erasure_requested_at = now() where id = $1', [id]);
  const restore = (id: string) =>
    db.query('update public.sessions set erasure_requested_at = null where id = $1', [id]);

  it('claim_chat_response returns null and counts nothing', async () => {
    const { sessionId } = await register();
    const count = async () =>
      (
        await db.query<{ c: number }>(
          'select chat_response_count as c from public.sessions where id = $1',
          [sessionId],
        )
      ).rows[0]!.c;
    await pend(sessionId);
    const r = await db.query<{ r: number | null }>('select public.claim_chat_response($1) as r', [
      sessionId,
    ]);
    expect(r.rows[0]!.r).toBeNull();
    expect(await count()).toBe(0);
    await restore(sessionId);
    expect(
      (await db.query<{ r: number }>('select public.claim_chat_response($1) as r', [sessionId]))
        .rows[0]!.r,
    ).toBe(1);
  });

  it('register_card does not replay a session pending removal', async () => {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
    const sessionId = crypto.randomUUID();
    const args = [sessionId, codes[0], eventId, userId, 'Rep'];
    await db.query('select public.register_card($1, $2, $3, $4, $5, null)', args);
    await pend(sessionId);
    await expect(
      db.query('select public.register_card($1, $2, $3, $4, $5, null)', args),
    ).rejects.toThrow('card_already_assigned');
    await restore(sessionId);
    await db.query('select public.register_card($1, $2, $3, $4, $5, null)', args);
  });

  it('a code that does not exist stops at card_not_found before any lock or row', async () => {
    const { userId, eventId } = await seedFixture(db, { cards: 0 });
    for (const sql of [
      `select public.register_card(gen_random_uuid(), 'NOPE0000', '${eventId}', '${userId}', 'Rep', null)`,
      `select public.mark_card_lost('NOPE0000', '${userId}')`,
      `select public.ops_reassign_card('NOPE0000', '${userId}')`,
    ]) {
      await expect(db.query(sql)).rejects.toThrow('card_not_found');
    }
  });

  async function queued() {
    const fx = await register();
    await db.query(
      `update public.sessions set details_completed_at = now(), enrichment_status = 'queued', details_revision = 1 where id = $1`,
      [fx.sessionId],
    );
    await db.query(
      `insert into public.jobs(type, session_id, user_id, payload) values ('enrich', $1, $2, '{"details_revision":1}')`,
      [fx.sessionId, fx.userId],
    );
    return fx;
  }
  const remove = (fx: { sessionId: string; userId: string }) =>
    db.query(`select public.prospect_remove_session($1, $2, 'first_visit', null)`, [
      fx.sessionId,
      fx.userId,
    ]);
  const restoreNotice = async (userId: string) => {
    const {
      rows: [n],
    } = await db.query<{ id: string }>(
      `select id from public.prospect_removals where user_id = $1 and status = 'pending'`,
      [userId],
    );
    await db.query('select public.restore_prospect_removal($1, $2)', [n!.id, userId]);
  };
  const enrichJobs = async (sessionId: string) =>
    (
      await db.query<{ status: string; last_error: string | null }>(
        `select status, last_error from public.jobs where session_id = $1 and type = 'enrich' order by created_at`,
        [sessionId],
      )
    ).rows;
  const sessionStatus = async (sessionId: string) =>
    (
      await db.query<{ enrichment_status: string }>(
        'select enrichment_status from public.sessions where id = $1',
        [sessionId],
      )
    ).rows[0]!.enrichment_status;

  it('removals cancel their queued enrich jobs, so they never crowd out real work', async () => {
    for (let i = 0; i < 6; i++) await remove(await queued());
    const live = await queued();
    const claimed = await db.query<{ session_id: string }>(
      `select session_id from public.claim_jobs('w', 1, array['enrich'])`,
    );
    expect(claimed.rows).toEqual([{ session_id: live.sessionId }]);
    // queue_stats ignores the cancelled jobs: nothing claimable is left, nothing is stale.
    const { rows } = await db.query<{ claimable: number; stale_queued: number }>(
      `select * from public.queue_stats(array['enrich'])`,
    );
    expect(rows[0]).toMatchObject({ claimable: 0, stale_queued: 0 });
  });

  it('a restore queues the enrichment again and the session completes', async () => {
    const fx = await queued();
    await remove(fx);
    expect(await enrichJobs(fx.sessionId)).toEqual([
      { status: 'dead', last_error: 'removal_requested' },
    ]);
    await restoreNotice(fx.userId);
    expect(await sessionStatus(fx.sessionId)).toBe('queued');
    const claimed = await db.query(`select id from public.claim_jobs('w', 5, array['enrich'])`);
    expect(claimed.rows.length).toBeGreaterThanOrEqual(1);
    const done = await db.query<{ r: string }>(
      `select public.complete_enrichment($1, '{}'::jsonb, 'pitch', 'm', 1, null) as r`,
      [fx.sessionId],
    );
    expect(done.rows[0]!.r).toBe('committed');
  });

  it('a restore requeues enrichment that was running when the removal came', async () => {
    const fx = await queued();
    await db.query(`select id from public.claim_jobs('w', 5, array['enrich'])`);
    expect(await sessionStatus(fx.sessionId)).toBe('processing');
    await remove(fx);
    // The worker finds nothing to read and gives up: the session must not be marked failed.
    await db.query(
      `update public.jobs set status = 'dead', last_error = 'session no longer exists' where session_id = $1`,
      [fx.sessionId],
    );
    expect(await sessionStatus(fx.sessionId)).toBe('processing');
    await restoreNotice(fx.userId);
    expect(await sessionStatus(fx.sessionId)).toBe('queued');
    expect((await enrichJobs(fx.sessionId)).map((j) => j.status)).toEqual(['dead', 'queued']);
  });

  it('yield, fail, restart and reap cancel a running job of a session pending removal', async () => {
    for (const how of ['yield', 'fail', 'restart', 'reap']) {
      const fx = await queued();
      await db.query(`select id from public.claim_jobs('w', 5, array['enrich'])`);
      await remove(fx);
      const call = {
        yield: `select public.yield_job(id, 'w', 0)::text as r from public.jobs where session_id = $1 and type = 'enrich'`,
        fail: `select public.fail_job(id, 'w', 'boom', 30) as r from public.jobs where session_id = $1 and type = 'enrich'`,
        restart: `select public.restart_job(id, 'w')::text as r from public.jobs where session_id = $1 and type = 'enrich'`,
        reap: `update public.jobs set locked_at = now() - interval '1 hour' where session_id = $1 and type = 'enrich' returning 'x' as r`,
      }[how]!;
      await db.query(call, [fx.sessionId]);
      if (how === 'reap') {
        const { rows } = await db.query<{ outcome: string }>(
          'select outcome from public.reap_jobs(600)',
        );
        expect(rows.map((r) => r.outcome)).toContain('cancelled');
      }
      expect(await enrichJobs(fx.sessionId), how).toEqual([
        { status: 'dead', last_error: 'removal_requested' },
      ]);
      await restoreNotice(fx.userId);
      expect(await sessionStatus(fx.sessionId), how).toBe('queued');
      expect(
        (await enrichJobs(fx.sessionId)).map((j) => j.status),
        how,
      ).toEqual(['dead', 'queued']);
    }
  });

  it('fail_job reports cancelled, not dead, so no job_dead alert is raised', async () => {
    const fx = await queued();
    await db.query(`select id from public.claim_jobs('w', 5, array['enrich'])`);
    await remove(fx);
    const { rows } = await db.query<{ r: string }>(
      `select public.fail_job(id, 'w', 'boom', null) as r from public.jobs where session_id = $1 and type = 'enrich'`,
      [fx.sessionId],
    );
    expect(rows[0]!.r).toBe('cancelled');
  });

  it('chat turns and drafts write nothing for a voided or deleted session, without an error', async () => {
    const voided = await register();
    await db.query("update public.sessions set status = 'voided' where id = $1", [
      voided.sessionId,
    ]);
    const gone = crypto.randomUUID();
    for (const id of [voided.sessionId, gone]) {
      await db.query(`select public.record_chat_turn($1, 'q', 'a')`, [id]);
      await db.query(`select public.record_assistant_turn($1, 'q', 'a')`, [id]);
      expect(
        (
          await db.query<{ r: boolean }>(
            `select public.save_followup_draft($1, 'email', 'x') as r`,
            [id],
          )
        ).rows[0]!.r,
      ).toBe(false);
    }
    expect(
      (
        await db.query('select 1 from public.chat_messages where session_id = $1', [
          voided.sessionId,
        ])
      ).rows,
    ).toEqual([]);
  });

  it('purge returns null, not 0, while another purge holds the database lock', async () => {
    // One connection re-enters its own advisory lock, so the busy branch is checked in the
    // definition; the cron side is covered in cron-purge-claim.test.ts.
    const fn = (
      await db.query<{ src: string }>(
        `select pg_get_functiondef('public.purge_expired_sessions(int,timestamptz,int)'::regprocedure) as src`,
      )
    ).rows[0]!.src;
    expect(fn).toMatch(/pg_try_advisory_xact_lock[\s\S]*return null/);
  });
});

describe('questions from a session pending removal', () => {
  async function question() {
    const fx = await register();
    const {
      rows: [row],
    } = await db.query<{ id: number }>(
      `insert into public.chat_unanswered(session_id, user_id, question)
       values ($1, $2, 'My number is 07700 900123') returning id`,
      [fx.sessionId, fx.userId],
    );
    return { ...fx, id: row!.id };
  }
  const pend = (sessionId: string) =>
    db.query('update public.sessions set erasure_requested_at = now() where id = $1', [sessionId]);
  // The Setup page's query: open questions whose session is live.
  const visible = async (userId: string) =>
    (
      await db.query(
        `select q.id from public.chat_unanswered q join public.sessions s on s.id = q.session_id
          where q.user_id = $1 and q.resolved_at is null
            and s.status = 'active' and s.erasure_requested_at is null`,
        [userId],
      )
    ).rows.length;

  it('are hidden from the rep, cannot be answered or dismissed, and return on restore', async () => {
    const q = await question();
    expect(await visible(q.userId)).toBe(1);
    await pend(q.sessionId);
    expect(await visible(q.userId)).toBe(0);
    await expect(
      db.query(`select public.answer_chat_question($1, $2, 'Q?', 'A.')`, [q.id, q.userId]),
    ).rejects.toThrow('question_not_found');
    expect(
      (
        await db.query<{ r: boolean }>('select public.dismiss_chat_question($1, $2) as r', [
          q.id,
          q.userId,
        ])
      ).rows[0]!.r,
    ).toBe(false);
    expect(
      (await db.query('select 1 from public.knowledge_base where user_id = $1', [q.userId])).rows,
    ).toEqual([]);

    await db.query('update public.sessions set erasure_requested_at = null where id = $1', [
      q.sessionId,
    ]);
    expect(await visible(q.userId)).toBe(1);
    expect(
      (
        await db.query<{ r: boolean }>('select public.dismiss_chat_question($1, $2) as r', [
          q.id,
          q.userId,
        ])
      ).rows[0]!.r,
    ).toBe(true);
  });
});

describe('purge_backlog_exists', () => {
  it('is true while a removal is due and false once it is purged', async () => {
    const { sessionId, userId } = await register();
    await db.query('select public.prospect_remove_session($1, $2, $3, null)', [
      sessionId,
      userId,
      'first_visit',
    ]);
    await db.query(
      "update public.sessions set erasure_requested_at = now() - interval '8 days' where id = $1",
      [sessionId],
    );
    const due = () =>
      db
        .query<{ d: boolean }>('select public.purge_backlog_exists(12) as d')
        .then((r) => r.rows[0]!.d);
    expect(await due()).toBe(true);
    await db.query('select public.purge_expired_sessions(12)');
    expect(await due()).toBe(false);
  });
});

describe('write guards', () => {
  it('mark_followup_sent writes nothing for a session pending removal, even when already sent', async () => {
    const { sessionId, userId } = await register();
    await db.query('update public.sessions set followup_sent_at = now() where id = $1', [
      sessionId,
    ]);
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      sessionId,
    ]);
    const { rows } = await db.query<{ r: boolean }>(
      'select public.mark_followup_sent($1, $2) as r',
      [sessionId, userId],
    );
    expect(rows[0]!.r).toBe(false);
  });

  it('rate_pitch refuses a session pending removal', async () => {
    const { sessionId, userId } = await register();
    await db.query(
      "update public.sessions set generated_pitch = 'Hi', erasure_requested_at = now() where id = $1",
      [sessionId],
    );
    await expect(
      db.query('select public.rate_pitch($1, $2, 1::smallint, null)', [sessionId, userId]),
    ).rejects.toThrow('session_not_found');
  });

  it('every writer of prospect data takes the advisory locks before any row lock or write', async () => {
    // Not subject to the rule, with the reason: delegates to a function that is; touches only
    // user-level data; or runs inside a caller that holds the locks already.
    const exempt = new Set([
      'answer_assistant_question', // delegates to answer_chat_question, then updates its own row
      'enable_review_before_live', // user-wide approval flags, no prospect data
      'ops_card_stock', // read-only report
      'set_updated_at',
      'showcase_items_cap',
      'cards_guard_programming', // trigger on card rows, no session or prospect data
      'cards_guard_screen_issuance',
      'cards_guard_single_use',
      'cards_record_screen_issuance',
      'clear_finder_profile_confirmation', // profile invalidation removes its dependent finder row
      'clear_stale_found_email', // AFTER trigger under the caller's session write
      'clear_capture_email_consent', // BEFORE trigger updates only NEW under the session write
      'crm_forget', // AFTER trigger scrubs dependent CRM rows and jobs under the caller's write
      'mark_permanent_session_removal', // AFTER trigger writes only an ID marker under the session row change
      'jobs_sync_enrichment', // trigger: mirrors a job's status into enrichment_status, no prospect data
      'queue_event_digests',
      'queue_weekly_digests',
      'queue_no_tap_followups',
      'queue_request_alerts', // enqueue jobs only
      // Triggers that end follow-up reminders: they fire inside the session or booking write,
      // whose caller already holds the locks.
      'followup_cancel_reminders_on_close',
      'followup_cancel_reminders_on_booking',
      // Autopilot's triggers, the same way: they only stop, note or re-plan its own rows.
      'autopilot_on_session_change',
      'autopilot_on_booking',
      'autopilot_on_request',
      'autopilot_on_finder_change', // enqueues ID-only plans during finder changes
      'autopilot_queue_sender_check', // enqueues a mailbox check using the rep and connection IDs
      // Writes only team_leads, an id list no other writer waits on while holding a team row. It cannot
      // take the locks itself (the session row is already being written); the test below proves that
      // everything able to fire it took them first.
      'sessions_team_capture',
      // Reads the team, changes only NEW, writes and locks no row at all.
      'autopilot_sends_team_left',
      'users_team_invites', // trigger on auth.users: deletes waiting team invites, no prospect data
    ]);
    const { rows } = await db.query<{ proname: string; def: string }>(
      `select p.proname, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prokind = 'f'
          and p.proname !~ '^(try_)?lock_'
          and (p.prorettype = 'trigger'::regtype
               or pg_get_functiondef(p.oid) ~* '(insert into|update|delete from)\\s+public\\.(sessions|cards|bookings|chat_messages|followup_drafts|card_leads|chat_unanswered|prospect_requests|prospect_removals|lead_email_finder|joined_lead_captures)\\y')`,
    );
    const checked: string[] = [];
    for (const { proname, def } of rows) {
      if (exempt.has(proname)) continue;
      const body = def.slice(def.search(/\bbegin\b/i));
      const lock = body.search(/lock_(card|session|session_tree|bookings)\(|try_lock_/);
      const firstRowLockOrWrite = body.search(
        /for (update|share)|(insert into|update|delete from)\s+public\./i,
      );
      expect(lock, `${proname} takes no advisory lock`).toBeGreaterThan(-1);
      expect(firstRowLockOrWrite === -1 || lock < firstRowLockOrWrite, proname).toBe(true);
      checked.push(proname);
    }
    expect(checked.length).toBeGreaterThan(25);
  });

  it('everything that can fire the team capture trigger holds the lead lock first', async () => {
    const { rows } = await db.query<{ proname: string; def: string }>(
      `select p.proname, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prokind = 'f'
          and pg_get_functiondef(p.oid) ~* '(insert into\\s+public\\.sessions\\y|update\\s+public\\.sessions[^;]*\\yset[^;]*\\yevent_id\\s*=)'
        order by 1`,
    );
    expect(rows.map((row) => row.proname)).toEqual([
      'create_card_free_lead',
      'move_session_to_event',
      'register_card',
    ]);
    for (const { proname, def } of rows) {
      const body = def.slice(def.search(/\bbegin\b/i));
      const write = body.search(/insert into\s+public\.sessions|update\s+public\.sessions/i);
      const lock = body.search(/lock_session(_tree)?\(/);
      expect([proname, lock > -1 && lock < write]).toEqual([proname, true]);
    }
    // And nobody files a lead around those three.
    const { rows: triggers } = await db.query<{ def: string }>(
      `select pg_get_triggerdef(oid) as def from pg_trigger where tgname = 'sessions_team_capture'`,
    );
    expect(triggers[0]!.def).toContain('AFTER INSERT OR UPDATE OF event_id');
  });

  it('a failed enrichment stores no research for a session pending removal', async () => {
    const { sessionId } = await register();
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      sessionId,
    ]);
    const { rows } = await db.query<{ r: string }>(
      `select public.reject_enrichment($1, '{"facts":["x"]}'::jsonb, 'bad', null) as r`,
      [sessionId],
    );
    expect(rows[0]!.r).toBe('inactive');
    expect(
      (await db.query('select research from public.sessions where id = $1', [sessionId])).rows[0],
    ).toEqual({ research: null });
  });

  it('enrichment, chat turns and follow-up drafts are dropped for a session pending removal', async () => {
    const { sessionId } = await register();
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      sessionId,
    ]);
    const { rows } = await db.query<{ r: string }>(
      `select public.complete_enrichment($1, '{}'::jsonb, 'pitch', 'm', null, null) as r`,
      [sessionId],
    );
    expect(rows[0]!.r).toBe('inactive');
    await db.query(`select public.record_chat_turn($1, 'q', 'a')`, [sessionId]);
    await db.query(`select public.record_assistant_turn($1, 'q', 'a')`, [sessionId]);
    expect(
      (
        await db.query<{ r: boolean }>(`select public.save_followup_draft($1, 'email', 'x') as r`, [
          sessionId,
        ])
      ).rows[0]!.r,
    ).toBe(false);
    for (const table of ['chat_messages', 'followup_drafts']) {
      expect(
        (await db.query(`select 1 from public.${table} where session_id = $1`, [sessionId])).rows,
      ).toEqual([]);
    }
    await db.query('update public.sessions set erasure_requested_at = null where id = $1', [
      sessionId,
    ]);
    await db.query(`select public.record_chat_turn($1, 'q', 'a')`, [sessionId]);
    expect(
      (await db.query('select 1 from public.chat_messages where session_id = $1', [sessionId]))
        .rows,
    ).toHaveLength(2);
  });
});
