import { createHash } from 'node:crypto';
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
  const {
    rows: [session],
  } = await db.query<{ card_id: string }>('select card_id from public.sessions where id = $1', [
    sessionId,
  ]);
  return { sessionId, userId, cardId: session!.card_id };
}

async function remove(sessionId: string, userId: string, proof: string, visitorHash?: string) {
  await db.query('select public.prospect_remove_session($1, $2, $3, $4)', [
    sessionId,
    userId,
    proof,
    visitorHash ?? null,
  ]);
}

async function notice(userId: string) {
  const { rows } = await db.query<{ id: string; status: string; session_id: string | null }>(
    'select id, status, session_id from public.prospect_removals where user_id = $1',
    [userId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function restore(noticeId: string, userId: string) {
  const { rows } = await db.query<{ restored: boolean }>(
    'select public.restore_prospect_removal($1, $2) as restored',
    [noticeId, userId],
  );
  return rows[0]?.restored;
}

it('hides immediately, keeps the session, and only lets the owning rep restore it', async () => {
  const { sessionId, userId, cardId } = await register();
  await remove(sessionId, userId, 'first_visit');
  await remove(sessionId, userId, 'first_visit');
  const pending = await notice(userId);
  expect(pending).toMatchObject({ status: 'pending', session_id: sessionId });
  const { rows } = await db.query(
    'select prospect_details_removed from public.cards where id = $1',
    [cardId],
  );
  expect(rows).toEqual([{ prospect_details_removed: true }]);

  const other = await seedFixture(db, { cards: 0 });
  expect(await restore(pending.id, other.userId)).toBe(false);
  expect(await restore(pending.id, userId)).toBe(true);
  expect(await notice(userId)).toMatchObject({ status: 'restored', session_id: null });
  expect(
    (
      await db.query(
        'select erasure_requested_at, prospect_details_removed from public.sessions join public.cards on cards.id = sessions.card_id where sessions.id = $1',
        [sessionId],
      )
    ).rows,
  ).toEqual([{ erasure_requested_at: null, prospect_details_removed: false }]);
});

it('purges pending sessions after seven days even with confirmed bookings', async () => {
  const { sessionId, userId } = await register();
  const uid = crypto.randomUUID();
  await db.query(
    "select public.record_booking($1, 'confirmed', $2, now(), 'visitor@example.com', 'Visitor', null)",
    [uid, sessionId],
  );
  await remove(sessionId, userId, 'first_visit');

  await db.exec("select public.purge_expired_sessions(12, now() + interval '6 days')");
  expect((await notice(userId)).status).toBe('pending');
  await db.exec("select public.purge_expired_sessions(12, now() + interval '8 days')");
  expect(await notice(userId)).toMatchObject({ status: 'erased', session_id: null });
  expect(
    (await db.query('select id from public.sessions where id = $1', [sessionId])).rows,
  ).toEqual([]);

  await db.query(
    "select public.record_booking($1, 'cancelled', null, null, 'visitor@example.com', 'Visitor', null)",
    [uid],
  );
  // A late delivery for the erased session may keep the slot, but never the attendee's details.
  expect(
    (
      await db.query(
        'select session_id, prospect_email, prospect_name from public.bookings where provider_event_id = $1',
        [uid],
      )
    ).rows,
  ).toEqual([{ session_id: null, prospect_email: null, prospect_name: null }]);
});

it('refuses restoration after the deadline even before the purge runs', async () => {
  const { sessionId, userId } = await register();
  await remove(sessionId, userId, 'first_visit');
  await db.query(
    "update public.sessions set erasure_requested_at = now() - interval '7 days' where id = $1",
    [sessionId],
  );
  expect(await restore((await notice(userId)).id, userId)).toBe(false);
});

it('erases answers-cookie sessions immediately and only removes leads with matching proof', async () => {
  const { sessionId, userId, cardId } = await register();
  const hash = 'a'.repeat(64);
  await db.query('update public.sessions set prospect_answer_token_hash = $2 where id = $1', [
    sessionId,
    hash,
  ]);
  for (const [email, proof] of [
    ['mine@example.com', hash],
    ['other@example.com', 'b'.repeat(64)],
  ]) {
    await db.query(
      "select public.save_card_lead($1, $2, 'Visitor', $3, null, null, null, false, 'v1', true, $4)",
      [cardId, userId, email, proof],
    );
  }
  await remove(sessionId, userId, 'answers');
  expect(await notice(userId)).toMatchObject({ status: 'erased', session_id: null });
  expect(
    (await db.query('select id from public.sessions where id = $1', [sessionId])).rows,
  ).toEqual([]);
  expect(
    (await db.query('select email from public.card_leads where card_id = $1', [cardId])).rows,
  ).toEqual([{ email: 'other@example.com' }]);
});

describe('late booking deliveries for erased sessions', () => {
  const booking = async (uid: string, status: string, sessionId: string | null, from?: string) =>
    db.query(
      "select public.record_booking($1, $2, $3, now(), 'visitor@example.com', 'Visitor', $4)",
      [uid, status, sessionId, from ?? null],
    );
  const stored = async (uid: string) =>
    (
      await db.query(
        'select session_id, prospect_email, prospect_name from public.bookings where provider_event_id = $1',
        [uid],
      )
    ).rows;
  const events = async () =>
    (await db.query("select 1 from public.session_events where type like 'booking_%'")).rows;

  it('keeps no attendee when a reschedule of an erased booking arrives without session metadata', async () => {
    const { sessionId, userId } = await register();
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    await booking(first, 'confirmed', sessionId);
    await remove(sessionId, userId, 'answers');
    await booking(second, 'confirmed', null, first);
    expect(await stored(second)).toEqual([
      { session_id: null, prospect_email: null, prospect_name: null },
    ]);
    // The new uid is now tombstoned too, so its own later cancellation stays clean.
    await booking(second, 'cancelled', null);
    expect(await stored(second)).toEqual([
      { session_id: null, prospect_email: null, prospect_name: null },
    ]);
  });

  it('tombstones a create that lost its session, so a later cancellation keeps no attendee', async () => {
    const { sessionId, userId } = await register();
    await remove(sessionId, userId, 'answers');
    const uid = crypto.randomUUID();
    await booking(uid, 'confirmed', sessionId);
    await booking(uid, 'cancelled', null);
    await booking(uid, 'confirmed', null);
    expect(await stored(uid)).toEqual([
      { session_id: null, prospect_email: null, prospect_name: null },
    ]);
    expect(
      (
        await db.query('select 1 from public.erased_booking_uids where uid_hash = $1', [
          createHash('sha256').update(uid).digest('hex'),
        ])
      ).rows,
    ).toHaveLength(1);
  });

  it('still links and records a normal booking, and writes no event for an erased one', async () => {
    const live = await register();
    const uid = crypto.randomUUID();
    await booking(uid, 'confirmed', live.sessionId);
    expect(await stored(uid)).toEqual([
      {
        session_id: live.sessionId,
        prospect_email: 'visitor@example.com',
        prospect_name: 'Visitor',
      },
    ]);
    await db.query('delete from public.session_events');
    const gone = await register();
    await remove(gone.sessionId, gone.userId, 'answers');
    await booking(crypto.randomUUID(), 'confirmed', gone.sessionId);
    expect(await events()).toEqual([]);
  });
});

describe('while a removal is pending', () => {
  async function pending() {
    const fx = await register();
    await db.query(
      `update public.sessions set details_completed_at = now(), prospect_name = 'Pat',
         registered_at = now() - interval '2 days' where id = $1`,
      [fx.sessionId],
    );
    await db.query(
      `insert into public.prospect_requests
         (session_id, kind, channel, contact_value, consent_version, requester_token_hash, created_at)
       values ($1, 'call', 'call', '+447700900123', 'v1', repeat('a',64), now() - interval '1 hour')`,
      [fx.sessionId],
    );
    await remove(fx.sessionId, fx.userId, 'first_visit');
    return fx;
  }
  const jobs = async (sessionId: string) =>
    (await db.query('select type from public.jobs where session_id = $1', [sessionId])).rows;

  it('queues no alert, follow-up draft job, enrichment snapshot or details edit', async () => {
    const fx = await pending();
    await db.query('select public.queue_request_alerts()');
    await db.query('select public.queue_no_tap_followups()');
    expect(await jobs(fx.sessionId)).toEqual([]);
    expect(
      (await db.query('select public.enrichment_snapshot($1) as s', [fx.sessionId])).rows,
    ).toEqual([{ s: null }]);
    await expect(
      db.query('select public.save_session_details($1, $2, \'{"prospect_name":"X"}\', true)', [
        fx.sessionId,
        fx.userId,
      ]),
    ).rejects.toThrow(/session_not_found/);

    // Restore brings all of it back.
    expect(await restore((await notice(fx.userId)).id, fx.userId)).toBe(true);
    await db.query('select public.queue_request_alerts()');
    await db.query('select public.queue_no_tap_followups()');
    expect((await jobs(fx.sessionId)).map((j) => (j as { type: string }).type).sort()).toEqual([
      'followup',
      'notify_contact',
    ]);
    expect(
      (await db.query('select public.enrichment_snapshot($1) is not null as s', [fx.sessionId]))
        .rows,
    ).toEqual([{ s: true }]);
  });
});

describe('leads left through the card form', () => {
  const lead = (cardId: string, userId: string, email: string, hash: string | null) =>
    db.query(
      "select public.save_card_lead($1, $2, 'Visitor', $3, null, null, null, false, 'v1', true, $4)",
      [cardId, userId, email, hash],
    );
  const emails = async (cardId: string) =>
    (
      await db.query<{ email: string }>(
        'select email from public.card_leads where card_id = $1 order by email',
        [cardId],
      )
    ).rows.map((r) => r.email);

  it('go with the prospect when the rep deletes the session, even from a never-proven visitor', async () => {
    const { sessionId, userId, cardId } = await register();
    await lead(cardId, userId, 'mine@example.com', 'c'.repeat(64));
    await db.query('select public.delete_session($1, $2)', [sessionId, userId]);
    expect(await emails(cardId)).toEqual([]);
  });

  it('survive a different visitor, and a restore does not orphan the prospect own lead', async () => {
    const { sessionId, userId, cardId } = await register();
    const [visit, answers, other] = ['d', 'e', 'f'].map((c) => c.repeat(64)) as [
      string,
      string,
      string,
    ];
    await db.query(
      'update public.sessions set prospect_visit_token_hash = $2, prospect_answer_token_hash = $3 where id = $1',
      [sessionId, visit, answers],
    );
    await lead(cardId, userId, 'other@example.com', other);
    await lead(cardId, userId, 'mine@example.com', answers);
    // The prospect removes with the visit proof; the lead's own hash is passed along.
    await remove(sessionId, userId, 'first_visit', answers);
    expect(await restore((await notice(userId)).id, userId)).toBe(true);
    await db.query('update public.sessions set prospect_answer_token_hash = null where id = $1', [
      sessionId,
    ]);
    await db.query('select public.delete_session($1, $2)', [sessionId, userId]);
    expect(await emails(cardId)).toEqual(['other@example.com']);
  });

  it('are erased with the session by the twelve-month purge', async () => {
    const { sessionId, userId, cardId } = await register();
    await lead(cardId, userId, 'mine@example.com', 'c'.repeat(64));
    await remove(sessionId, userId, 'first_visit');
    await db.exec("select public.purge_expired_sessions(12, now() + interval '8 days')");
    expect(await emails(cardId)).toEqual([]);
  });

  it('are refused once the card is removed, and the legacy 10-argument call behaves the same', async () => {
    const { sessionId, userId, cardId } = await register();
    await remove(sessionId, userId, 'first_visit');
    await expect(lead(cardId, userId, 'late@example.com', null)).rejects.toThrow(/card_removed/);
    await expect(
      db.query(
        "select public.save_card_lead($1, $2, 'V', 'old@example.com', null, null, null, false, 'v1', true)",
        [cardId, userId],
      ),
    ).rejects.toThrow(/card_removed/);
  });
});

describe('cards and sessions racing a removal', () => {
  const card = async (cardId: string) =>
    (
      await db.query<{ status: string; prospect_details_removed: boolean }>(
        'select status, prospect_details_removed from public.cards where id = $1',
        [cardId],
      )
    ).rows[0];

  it('refuses to release or void a card whose prospect asked for removal', async () => {
    const { sessionId, userId, cardId } = await register();
    await remove(sessionId, userId, 'first_visit');
    await expect(
      db.query('select public.release_card($1, $2)', [sessionId, userId]),
    ).rejects.toThrow(/card_not_releasable/);
    await expect(
      db.query('select public.void_session($1, $2)', [sessionId, userId]),
    ).rejects.toThrow(/session_not_found/);
    expect(await card(cardId)).toMatchObject({ prospect_details_removed: true });
    // Restore works because the session still holds the card.
    expect(await restore((await notice(userId)).id, userId)).toBe(true);
  });

  it('never marks or voids a reissued card from the released session', async () => {
    const { sessionId, userId, cardId } = await register();
    const {
      rows: [code],
    } = await db.query<{ code: string; event_id: string }>(
      'select c.code, s.event_id from public.cards c join public.sessions s on s.card_id = c.id where c.id = $1',
      [cardId],
    );
    await db.query('select public.release_card($1, $2)', [sessionId, userId]);
    const next = crypto.randomUUID();
    await db.query('select public.register_card($1, $2, $3, $4, $5, null)', [
      next,
      code!.code,
      code!.event_id,
      userId,
      'Rep',
    ]);

    // A removal for the old, voided session changes nothing about the card's new session.
    expect(
      (
        await db.query<{ ok: boolean }>(
          "select public.prospect_remove_session($1, $2, 'first_visit') as ok",
          [sessionId, userId],
        )
      ).rows[0]?.ok,
    ).toBe(false);
    expect(await card(cardId)).toMatchObject({ prospect_details_removed: false });
    // Deleting (or purging) the old session leaves the card with its new prospect.
    await db.query('select public.delete_session($1, $2)', [sessionId, userId]);
    expect((await card(cardId))?.status).not.toBe('voided');
    expect(
      (await db.query('select status from public.sessions where id = $1', [next])).rows,
    ).toEqual([{ status: 'active' }]);
  });

  it('does not restore a notice whose session was voided', async () => {
    const { sessionId, userId } = await register();
    await remove(sessionId, userId, 'first_visit');
    await db.query("update public.sessions set status = 'voided' where id = $1", [sessionId]);
    expect(await restore((await notice(userId)).id, userId)).toBe(false);
  });
});

describe('writes that land after a removal', () => {
  async function pendingWithPitch() {
    const fx = await register();
    await db.query(
      `update public.sessions set details_completed_at = now(), prospect_name = 'Pat',
         enrichment_status = 'completed', generated_pitch = 'Hi' where id = $1`,
      [fx.sessionId],
    );
    await remove(fx.sessionId, fx.userId, 'first_visit');
    return fx;
  }

  it('records no view and queues no tap alert', async () => {
    const { sessionId, userId } = await register();
    await remove(sessionId, userId, 'first_visit');
    expect(
      (await db.query('select public.record_prospect_view($1) as first', [sessionId])).rows,
    ).toEqual([{ first: false }]);
    expect(
      (
        await db.query('select view_count, first_viewed_at from public.sessions where id = $1', [
          sessionId,
        ])
      ).rows,
    ).toEqual([{ view_count: 0, first_viewed_at: null }]);
    expect(
      (
        await db.query("select 1 from public.jobs where session_id = $1 and type = 'notify_tap'", [
          sessionId,
        ])
      ).rows,
    ).toEqual([]);
  });

  it.each([
    ['set_rep_pitch', "select public.set_rep_pitch($1, $2, 'Mine')"],
    ['set_rep_pitch (reset)', 'select public.set_rep_pitch($1, $2, null)'],
    ['approve_pitch', "select public.approve_pitch($1, $2, true, 1, 'completed')"],
    ['approve_pitch (withdraw)', 'select public.approve_pitch($1, $2, false)'],
    ['confirm_prospect_website', "select public.confirm_prospect_website($1, $2, 'https://x.co')"],
    ['requeue_enrichment', 'select public.requeue_enrichment($1, $2)'],
    ['rate_pitch', "select public.rate_pitch($1, $2, 1::smallint, 'meh')"],
  ])('refuses %s', async (_name, sql) => {
    const { sessionId, userId } = await pendingWithPitch();
    await expect(db.query(sql, [sessionId, userId])).rejects.toThrow(/session_not_found/);
    expect(
      (
        await db.query("select 1 from public.jobs where session_id = $1 and type = 'enrich'", [
          sessionId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it('marks no follow-up sent, completes no request and moves the session to no event', async () => {
    const { sessionId, userId } = await pendingWithPitch();
    const {
      rows: [request],
    } = await db.query<{ id: string }>(
      `insert into public.prospect_requests
         (session_id, kind, channel, contact_value, consent_version, requester_token_hash)
       values ($1, 'call', 'call', '+447700900123', 'v1', repeat('a',64)) returning id`,
      [sessionId],
    );
    expect(
      (await db.query('select public.mark_followup_sent($1, $2) as ok', [sessionId, userId])).rows,
    ).toEqual([{ ok: false }]);
    expect(
      (
        await db.query('select public.mark_prospect_request_done($1, $2, $3) as ok', [
          sessionId,
          request!.id,
          userId,
        ])
      ).rows,
    ).toEqual([{ ok: false }]);
    const {
      rows: [event],
    } = await db.query<{ id: string }>(
      "insert into public.events(user_id, name) values ($1, 'Other') returning id",
      [userId],
    );
    await expect(
      db.query('select public.move_session_to_event($1, $2, $3)', [sessionId, event!.id, userId]),
    ).rejects.toThrow(/session_not_found/);
    expect(
      (
        await db.query(
          `select s.followup_sent_at, r.status from public.sessions s
             join public.prospect_requests r on r.session_id = s.id where s.id = $1`,
          [sessionId],
        )
      ).rows,
    ).toEqual([{ followup_sent_at: null, status: 'open' }]);
  });

  it('records no view on a released or voided session', async () => {
    const { sessionId, userId } = await register();
    await db.query('select public.void_session($1, $2)', [sessionId, userId]);
    expect(
      (await db.query('select public.record_prospect_view($1) as first', [sessionId])).rows,
    ).toEqual([{ first: false }]);
    expect(
      (
        await db.query("select 1 from public.jobs where session_id = $1 and type = 'notify_tap'", [
          sessionId,
        ])
      ).rows,
    ).toEqual([]);
  });
});

describe('pre-v0.3.0 leads with no session or token', () => {
  const legacy = (userId: string, cardId: string, email: string, createdAt = 'now()') =>
    db.query(
      `insert into public.card_leads (user_id, card_id, name, email, consent_version, created_at)
       values ($1, $2, 'Visitor', $3, 'v1', ${createdAt})`,
      [userId, cardId, email],
    );
  const emails = async (cardId: string) =>
    (
      await db.query<{ email: string }>(
        'select email from public.card_leads where card_id = $1 order by email',
        [cardId],
      )
    ).rows.map((r) => r.email);

  it('are erased with the session when the email is one the prospect gave since registration', async () => {
    const { sessionId, userId, cardId } = await register();
    await db.query(
      `update public.sessions set prospect_email = ' Pat@Example.com',
         prospect_submitted_email = 'INFO@example.com' where id = $1`,
      [sessionId],
    );
    // The prospect's own answers address, left since registration: theirs.
    await legacy(userId, cardId, 'info@example.com');
    await legacy(userId, cardId, 'someone@example.com');
    // The rep's recorded address, but left before this session existed: another visit.
    await legacy(userId, cardId, 'pat@example.com', "now() - interval '30 days'");
    await db.query('select public.delete_session($1, $2)', [sessionId, userId]);
    expect(await emails(cardId)).toEqual(['pat@example.com', 'someone@example.com']);
  });

  it('are hidden with the session while the removal is pending', async () => {
    const { sessionId, userId, cardId } = await register();
    await db.query(
      "update public.sessions set prospect_submitted_email = 'pat@example.com' where id = $1",
      [sessionId],
    );
    await legacy(userId, cardId, 'pat@example.com');
    await remove(sessionId, userId, 'first_visit');
    expect(
      (await db.query('select session_id from public.card_leads where card_id = $1', [cardId]))
        .rows,
    ).toEqual([{ session_id: sessionId }]);
  });
});
