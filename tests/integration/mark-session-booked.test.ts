import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb, seedFixture } from './harness';

const migration = '20261210040000_mark_session_booked.sql';
const fixes = '20261210050000_manual_booking_fixes.sql';
const fixes2 = '20261210060000_manual_booking_fixes_2.sql';

async function setup(db: Awaited<ReturnType<typeof createTestDb>>) {
  const { userId, eventId, codes } = await seedFixture(db, { cards: 1 });
  const sessionId = crypto.randomUUID();
  await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
    sessionId,
    codes[0],
    eventId,
    userId,
  ]);
  const other = crypto.randomUUID();
  await db.query('insert into auth.users(id, email) values ($1, $2)', [other, 'o@x.test']);
  return { userId, sessionId, other };
}

const mark = (db: Awaited<ReturnType<typeof createTestDb>>, s: string, u: string, at?: string) =>
  db
    .query<{ id: string | null }>('select public.mark_session_booked($1, $2, $3) as id', [
      s,
      u,
      at ?? null,
    ])
    .then((r) => r.rows[0]!.id);
const unmark = (
  db: Awaited<ReturnType<typeof createTestDb>>,
  s: string,
  u: string,
  id: string | null,
) =>
  db
    .query<{ ok: boolean }>('select public.unmark_session_booked($1, $2, $3) as ok', [s, u, id])
    .then((r) => r.rows[0]!.ok);
const cancelledEvents = (db: Awaited<ReturnType<typeof createTestDb>>, s: string) =>
  db
    .query<{ n: number }>(
      "select count(*)::int as n from public.session_events where session_id = $1 and type = 'booking_cancelled'",
      [s],
    )
    .then((r) => r.rows[0]!.n);
const rows = (db: Awaited<ReturnType<typeof createTestDb>>, s: string) =>
  db
    .query<{ provider: string; status: string }>(
      'select provider, status, starts_at from public.bookings where session_id = $1 order by created_at',
      [s],
    )
    .then((r) => r.rows);

it('marks booked once, idempotently, as a manual booking with a date', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    const first = await mark(db, sessionId, userId, '2026-12-20T10:00:00Z');
    expect(first).toBeTruthy();
    expect(await mark(db, sessionId, userId)).toBe(first);
    const list = await rows(db, sessionId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ provider: 'manual', status: 'confirmed' });
    const events = await db.query(
      "select type from public.session_events where session_id = $1 and type = 'booking_created'",
      [sessionId],
    );
    expect(events.rows).toHaveLength(1);
  } finally {
    await db.close();
  }
});

it('refuses another rep, a voided session and one pending erasure', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId, other } = await setup(db);
    expect(await mark(db, sessionId, other)).toBeNull();
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      sessionId,
    ]);
    expect(await mark(db, sessionId, userId)).toBeNull();
    await db.query(
      "update public.sessions set erasure_requested_at = null, status = 'voided' where id = $1",
      [sessionId],
    );
    expect(await mark(db, sessionId, userId)).toBeNull();
    expect(await mark(db, crypto.randomUUID(), userId)).toBeNull();
    expect(await rows(db, sessionId)).toEqual([]);
  } finally {
    await db.close();
  }
});

it('undo cancels only a manual booking, only for its own rep, and never a Cal.com one', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId, other } = await setup(db);
    const undo = (u: string, id: string | null) => unmark(db, sessionId, u, id);

    const manual = await mark(db, sessionId, userId);
    expect(await undo(other, manual)).toBe(false);
    expect(await undo(userId, manual)).toBe(true);
    // A retry of the same id succeeds and records nothing more.
    expect(await undo(userId, manual)).toBe(true);
    expect(await cancelledEvents(db, sessionId)).toBe(1);
    expect((await rows(db, sessionId))[0]).toMatchObject({
      provider: 'manual',
      status: 'cancelled',
    });

    // A Cal.com booking is untouched by undo, and marking while it is live adds nothing.
    await db.query(
      "select public.record_booking('uid-1', 'confirmed', $1, now(), null, null, null)",
      [sessionId],
    );
    const live = (
      await db.query<{ id: string }>("select id from public.bookings where provider = 'cal.com'")
    ).rows[0]!.id;
    expect(await undo(userId, live)).toBe(false);
    expect((await rows(db, sessionId)).find((r) => r.provider === 'cal.com')?.status).toBe(
      'confirmed',
    );
    expect(await mark(db, sessionId, userId)).toBe(live);
    const list = await rows(db, sessionId);
    expect(list.filter((r) => r.status === 'confirmed')).toEqual([
      expect.objectContaining({ provider: 'cal.com' }),
    ]);
  } finally {
    await db.close();
  }
});

it('a manual booking closes replies and is deleted with the session', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    await mark(db, sessionId, userId);
    expect(
      (await db.query('select public.delete_session($1, $2) as ok', [sessionId, userId])).rows[0],
    ).toEqual({ ok: true });
    expect(await rows(db, sessionId)).toEqual([]);
  } finally {
    await db.close();
  }
});

it('a stale Undo cannot cancel a newer mark', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    const first = await mark(db, sessionId, userId);
    expect(await unmark(db, sessionId, userId, first)).toBe(true);
    const second = await mark(db, sessionId, userId);
    expect(second).not.toBe(first);
    expect(await unmark(db, sessionId, userId, first)).toBe(true);
    expect((await rows(db, sessionId)).map((r) => r.status)).toEqual(['cancelled', 'confirmed']);
    expect(await unmark(db, sessionId, userId, crypto.randomUUID())).toBe(false);
    expect(await unmark(db, sessionId, userId, null)).toBe(false);
  } finally {
    await db.close();
  }
});

const calWebhook = (db: Awaited<ReturnType<typeof createTestDb>>, uid: string, s: string | null) =>
  db.query(
    "select public.record_booking($1, 'confirmed', $2, now() + interval '2 days', null, null, null)",
    [uid, s],
  );
const confirmed = async (db: Awaited<ReturnType<typeof createTestDb>>, s: string) =>
  (await rows(db, s)).filter((r) => r.status === 'confirmed').map((r) => r.provider);

it('a Cal.com booking supersedes a by-hand mark, whichever arrives first', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    // Mark first, webhook second: one live booking, the Cal.com one.
    await mark(db, sessionId, userId);
    await calWebhook(db, 'uid-a', sessionId);
    expect(await confirmed(db, sessionId)).toEqual(['cal.com']);
    // A replayed delivery changes nothing.
    await calWebhook(db, 'uid-a', sessionId);
    expect(await confirmed(db, sessionId)).toEqual(['cal.com']);
  } finally {
    await db.close();
  }
});

it('a Cal.com booking recorded before the mark leaves the mark a no-op', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    await calWebhook(db, 'uid-b', sessionId);
    await mark(db, sessionId, userId);
    expect(await confirmed(db, sessionId)).toEqual(['cal.com']);
  } finally {
    await db.close();
  }
});

it('a cancelled predecessor that links a confirmed replacement supersedes the mark', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    await mark(db, sessionId, userId, new Date(Date.now() + 86_400_000).toISOString());
    // The replacement arrives first, unlinked and confirmed; its predecessor's cancellation
    // then names the lead and links it.
    await db.query(
      "select public.record_booking('replacement', 'confirmed', null, now() + interval '2 days', null, null, 'predecessor')",
    );
    await db.query(
      "select public.record_booking('predecessor', 'cancelled', $1, now() + interval '2 days', null, null, null)",
      [sessionId],
    );
    expect(await confirmed(db, sessionId)).toEqual(['cal.com']);
  } finally {
    await db.close();
  }
});

it('counts booked leads in SQL, once each, whatever the number of rows', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    const count = (ids: string[]) =>
      db
        .query<{ n: number }>('select public.count_booked_sessions($1::uuid[]) as n', [ids])
        .then((r) => r.rows[0]!.n);
    expect(await count([sessionId])).toBe(0);
    await db.query(
      "insert into public.bookings(session_id, provider, provider_event_id, status) values ($1, 'manual', 'a', 'confirmed'), ($1, 'cal.com', 'b', 'confirmed'), ($1, 'cal.com', 'c', 'cancelled')",
      [sessionId],
    );
    expect(await count([sessionId, crypto.randomUUID()])).toBe(1);
    expect(await count([])).toBe(0);
    expect(userId).toBeTruthy();
  } finally {
    await db.close();
  }
});

it('a by-hand mark closes new replies, and Undo opens them again', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    await db.query(
      'update public.sessions set first_viewed_at = now(), details_completed_at = now() where id = $1',
      [sessionId],
    );
    const reply = () =>
      db.query(
        "select * from public.replace_prospect_request($1, 'details', 'whatsapp', '+447700900123', 'today', '2026-11-14-v1', $2, null)",
        [sessionId, 'a'.repeat(64)],
      );
    const id = await mark(db, sessionId, userId);
    await expect(reply()).rejects.toThrow(/request_closed/);
    await unmark(db, sessionId, userId, id);
    await expect(reply()).resolves.toBeTruthy();
  } finally {
    await db.close();
  }
});

it('a by-hand mark never keeps a lead past the normal retention period', async () => {
  const db = await createTestDb();
  try {
    const { userId, sessionId } = await setup(db);
    await db.query(
      "insert into public.bookings(session_id, provider, provider_event_id, status, starts_at) values ($1, 'manual', 'm1', 'confirmed', null)",
      [sessionId],
    );
    const purge = (at: string) =>
      db.query('select public.purge_expired_sessions(12, $1) as n', [at]);
    const exists = async () =>
      (await db.query('select 1 from public.sessions where id = $1', [sessionId])).rows.length;

    // Marked now, undated: it protects the lead for the normal period only.
    await purge(new Date(Date.now() + 6 * 30 * 86_400_000).toISOString());
    expect(await exists()).toBe(1);
    // A meeting date later than the mark extends it from the meeting.
    const meeting = new Date(Date.now() + 20 * 30 * 86_400_000);
    await db.query("update public.bookings set starts_at = $1 where provider_event_id = 'm1'", [
      meeting.toISOString(),
    ]);
    await purge(new Date(meeting.getTime() + 6 * 30 * 86_400_000).toISOString());
    expect(await exists()).toBe(1);
    // Past the period from the later of the two, it no longer protects the lead.
    await purge(new Date(meeting.getTime() + 14 * 30 * 86_400_000).toISOString());
    expect(await exists()).toBe(0);
    expect(userId).toBeTruthy();
  } finally {
    await db.close();
  }
});

const rollbackOf = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, 'utf8')
    .split('-- BEGIN ROLLBACK\n')[1]!
    .split('-- END ROLLBACK')[0]!
    .split('\n')
    .filter((line) => /^-- drop /.test(line))
    .map((line) => line.replace(/^-- /, ''))
    .join('\n');
const exists = async (db: Awaited<ReturnType<typeof createTestDb>>, signature: string) =>
  (await db.query<{ f: string | null }>('select to_regprocedure($1) as f', [signature])).rows[0]!
    .f !== null;

it('is service-role only, and the published rollbacks remove the functions they add', async () => {
  const db = await createTestDb();
  try {
    const acl = await db.query(
      `select has_function_privilege('authenticated', 'public.mark_session_booked(uuid,uuid,timestamptz)', 'execute') as a,
              has_function_privilege('anon', 'public.unmark_session_booked(uuid,uuid,uuid)', 'execute') as b,
              has_function_privilege('service_role', 'public.unmark_session_booked(uuid,uuid,uuid)', 'execute') as c`,
    );
    expect(acl.rows[0]).toEqual({ a: false, b: false, c: true });
    await db.exec(rollbackOf(fixes2));
    expect(await exists(db, 'public.count_booked_sessions(uuid[])')).toBe(false);
    await db.exec(rollbackOf(fixes));
    expect(await exists(db, 'public.unmark_session_booked(uuid,uuid,uuid)')).toBe(false);
  } finally {
    await db.close();
  }
  // The first migration's own rollback, run on the database as it was before the fixes.
  const before = await createTestDb(fixes);
  try {
    await before.exec(rollbackOf(migration));
    expect(await exists(before, 'public.mark_session_booked(uuid,uuid,timestamptz)')).toBe(false);
    expect(await exists(before, 'public.unmark_session_booked(uuid,uuid)')).toBe(false);
  } finally {
    await before.close();
  }
});
