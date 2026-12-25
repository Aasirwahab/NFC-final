import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

const migration = '20261214090000_followup_composer.sql';

async function lead(db: TestDb, userId: string, eventId: string, code: string) {
  const id = crypto.randomUUID();
  await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
    id,
    code,
    eventId,
    userId,
  ]);
  return id;
}

const save = (
  db: TestDb,
  sessionId: string,
  userId: string,
  channel: string,
  body: string,
  origin = 'ai',
) =>
  db
    .query<{ id: string | null }>(
      'select public.followup_save_version($1, $2, $3, $4, $5, $6, $7) as id',
      [sessionId, userId, channel, origin, body, null, origin === 'own' ? 'unchecked' : 'passed'],
    )
    .then((r) => r.rows[0]!.id);

const record = (
  db: TestDb,
  sessionId: string,
  userId: string,
  kind: string,
  version: string | null,
  handoff: string | null = null,
) =>
  db
    .query<{ id: string | null }>('select public.followup_record($1, $2, $3, $4, $5) as id', [
      sessionId,
      userId,
      kind,
      version,
      handoff,
    ])
    .then((r) => r.rows[0]!.id);

const remind = (db: TestDb, sessionId: string, userId: string, version: string) =>
  db
    .query<{ id: string | null }>(
      "select public.followup_set_reminder($1, $2, $3, now() + interval '1 day', 'Europe/London') as id",
      [sessionId, userId, version],
    )
    .then((r) => r.rows[0]!.id);

const reminders = (db: TestDb, sessionId: string) =>
  db
    .query<{ status: string; ended_reason: string | null }>(
      'select status, ended_reason from public.followup_reminders where session_id = $1 order by ended_reason, created_at',
      [sessionId],
    )
    .then((r) => r.rows);

describe('follow-up composer schema', () => {
  let db: TestDb;
  let rep: { userId: string; eventId: string; codes: string[] };
  let other: { userId: string; eventId: string; codes: string[] };

  beforeAll(async () => {
    db = await createTestDb();
    rep = await seedFixture(db, { cards: 11 });
    other = await seedFixture(db, { cards: 2 });
  });
  afterAll(async () => db.close());

  it('keeps one draft per lead and channel, for all four channels, with a version each save', async () => {
    const id = await lead(db, rep.userId, rep.eventId, rep.codes[0]!);
    for (const channel of ['email', 'whatsapp', 'sms', 'linkedin']) {
      expect(await save(db, id, rep.userId, channel, `Hi from ${channel}`)).toBeTruthy();
    }
    await save(db, id, rep.userId, 'email', 'My own words', 'own');
    const drafts = await db.query(
      'select channel, draft_text from public.followup_drafts where session_id = $1 order by channel',
      [id],
    );
    expect(drafts.rows).toHaveLength(4);
    expect(drafts.rows[0]).toEqual({ channel: 'email', draft_text: 'My own words' });
    const versions = await db.query(
      'select count(*)::int as n from public.followup_draft_versions where session_id = $1',
      [id],
    );
    expect(versions.rows).toEqual([{ n: 5 }]);
  });

  it('refuses a LinkedIn version over 200 characters and own words marked as passed', async () => {
    const id = await lead(db, rep.userId, rep.eventId, rep.codes[1]!);
    await expect(save(db, id, rep.userId, 'linkedin', 'x'.repeat(201))).rejects.toThrow(
      /followup_versions_linkedin_limit/,
    );
    await expect(
      db.query('select public.followup_save_version($1, $2, $3, $4, $5, null, $6)', [
        id,
        rep.userId,
        'email',
        'own',
        'Hello',
        'passed',
      ]),
    ).rejects.toThrow(/followup_versions_own_unchecked/);
  });

  it("denies another rep's writes and reads (RPC ownership and RLS)", async () => {
    const id = await lead(db, rep.userId, rep.eventId, rep.codes[2]!);
    const version = (await save(db, id, rep.userId, 'email', 'Hello'))!;
    await remind(db, id, rep.userId, version);
    const handoff = (await record(db, id, rep.userId, 'handed_off', version))!;

    // The other rep through the server functions: nothing happens.
    expect(await save(db, id, other.userId, 'email', 'Hijack')).toBeNull();
    expect(await record(db, id, other.userId, 'marked_sent', null, handoff)).toBeNull();
    expect(await remind(db, id, other.userId, version)).toBeNull();
    // A version from another lead cannot be bound to this one.
    const theirs = await lead(db, other.userId, other.eventId, other.codes[0]!);
    expect(await record(db, theirs, other.userId, 'marked_sent', null, handoff)).toBeNull();

    // No API role can read these tables (T-017): the signed-in role is refused outright.
    await db.exec('set role authenticated');
    try {
      await expect(db.query('select * from public.followup_reminders')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('reset role');
    }
    // The RLS policies are the backstop if a read grant ever returns: exercise them under one.
    await db.exec(`grant select on public.sessions, public.followup_draft_versions,
      public.followup_events, public.followup_reminders to authenticated`);
    const counts = async (userId: string) => {
      await db.exec('set role authenticated');
      await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
      try {
        const r = await db.query<{ v: number; e: number; r: number }>(
          `select (select count(*)::int from public.followup_draft_versions where session_id = $1) as v,
                  (select count(*)::int from public.followup_events where session_id = $1) as e,
                  (select count(*)::int from public.followup_reminders where session_id = $1) as r`,
          [id],
        );
        return r.rows[0];
      } finally {
        await db.exec('reset role');
      }
    };
    expect(await counts(other.userId)).toEqual({ v: 0, e: 0, r: 0 });
    expect(await counts(rep.userId)).toEqual({ v: 1, e: 1, r: 1 });
    await db.exec(`revoke select on public.sessions, public.followup_draft_versions,
      public.followup_events, public.followup_reminders from authenticated`);

    // The signed-in role cannot write, even its own rows, nor call the functions.
    await db.exec('set role authenticated');
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [rep.userId]);
    try {
      await expect(
        db.query("update public.followup_reminders set status = 'done' where session_id = $1", [
          id,
        ]),
      ).rejects.toThrow(/permission denied/);
      await expect(save(db, id, rep.userId, 'email', 'Direct')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('reset role');
    }
    await db.exec('set role anon');
    try {
      await expect(db.query('select * from public.followup_events')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('reset role');
    }
  });

  it('answers one hand-off once, binds it to its version and channel, and ends only its own reminder', async () => {
    const id = await lead(db, rep.userId, rep.eventId, rep.codes[3]!);
    const version = (await save(db, id, rep.userId, 'whatsapp', 'Hi'))!;
    const handoff = (await record(db, id, rep.userId, 'handed_off', version))!;
    // A reminder pinned to a DIFFERENT version is not the send's to clear.
    const elsewhere = (await save(db, id, rep.userId, 'email', 'Other'))!;
    await remind(db, id, rep.userId, elsewhere);
    const first = await record(db, id, rep.userId, 'marked_sent', null, handoff);
    const again = await record(db, id, rep.userId, 'marked_sent', null, handoff);
    expect(first).toBeTruthy();
    expect(again).toBe(first);
    expect(await reminders(db, id)).toEqual([{ status: 'pending', ended_reason: null }]);
    const events = await db.query(
      `select kind, channel, draft_version_id = $2 as bound, handoff_id = $3 as answers
         from public.followup_events where session_id = $1 and kind = 'marked_sent'`,
      [id, version, handoff],
    );
    expect(events.rows).toEqual([
      { kind: 'marked_sent', channel: 'whatsapp', bound: true, answers: true },
    ]);
    const sent = await db.query(
      "select count(*)::int as n from public.session_events where session_id = $1 and type = 'followup_sent'",
      [id],
    );
    expect(sent.rows).toEqual([{ n: 1 }]);
    // A new hand-off is a new send; the reminder pinned to its version is the one that ends.
    await remind(db, id, rep.userId, version);
    const second = (await record(db, id, rep.userId, 'handed_off', version))!;
    expect(await record(db, id, rep.userId, 'marked_sent', null, second)).not.toBe(first);
    expect(await reminders(db, id)).toEqual([
      { status: 'cancelled', ended_reason: 'replaced' },
      { status: 'done', ended_reason: 'sent' },
    ]);
    // An answer needs a hand-off: a version id alone records nothing.
    expect(await record(db, id, rep.userId, 'marked_sent', version)).toBeNull();
  });

  it.each(['physical', 'digital'])(
    'records only if the %s ask still matches under the session lock',
    async (source) => {
      const { codes, eventId, userId } = await seedFixture(db, { cards: 1 });
      const sessionId =
        source === 'physical' ? await lead(db, userId, eventId, codes[0]!) : crypto.randomUUID();
      if (source === 'digital') {
        await db.query('select public.create_rep_lead($1,$2)', [sessionId, userId]);
        await db.query(
          'select public.save_session_details($1,$2,\'{"prospect_name":"Ana"}\'::jsonb,false)',
          [sessionId, userId],
        );
        expect(
          (await db.query('select public.ensure_lead_page($1,$2) as code', [sessionId, userId]))
            .rows,
        ).toEqual([{ code: expect.any(String) }]);
      }
      const version = await save(db, sessionId, userId, 'email', 'Hello');
      const contact = 'attendee@example.test';
      const addAsk = async () => {
        const id = crypto.randomUUID();
        await db.query(
          `insert into public.prospect_requests
          (id, session_id, kind, channel, contact_value, consent_version, requester_token_hash)
         values ($1, $2, 'details', 'email', $3, 'test', $4)`,
          [id, sessionId, contact, 'a'.repeat(64)],
        );
        return id;
      };
      const log = (id: string | null, email = contact, owner = userId) =>
        db.query('select public.followup_record_handoff($1, $2, $3, $4, $5, $6) as id', [
          sessionId,
          owner,
          version,
          id,
          id ? 'email' : null,
          id ? email : null,
        ]);
      const expected = await addAsk();
      expect((await log(expected, contact, other.userId)).rows).toEqual([{ id: null }]);
      await expect(log(null)).rejects.toThrow('ask_changed');
      await expect(log(expected, 'previous@example.test')).rejects.toThrow('ask_changed');
      await db.query("update public.prospect_requests set status = 'withdrawn' where id = $1", [
        expected,
      ]);
      await expect(log(expected)).rejects.toThrow('ask_changed');
      const replacement = await addAsk();
      await expect(log(expected)).rejects.toThrow('ask_changed');
      expect(
        (await db.query('select id from public.followup_events where session_id = $1', [sessionId]))
          .rows,
      ).toEqual([]);
      await db.exec('set role authenticated');
      await expect(log(replacement)).rejects.toThrow('permission denied');
      await db.exec('set role service_role');
      try {
        expect((await log(replacement)).rows).toEqual([{ id: expect.any(String) }]);
      } finally {
        await db.exec('reset role');
      }
    },
  );

  it('rechecks right before a hand-off: replied, opted out, booked and erased leads are refused', async () => {
    const open = (id: string) =>
      db
        .query<{ s: string | null }>('select public.followup_handoff_open($1, $2) as s', [
          id,
          rep.userId,
        ])
        .then((r) => r.rows[0]!.s);
    const live = await lead(db, rep.userId, rep.eventId, rep.codes[8]!);
    const version = (await save(db, live, rep.userId, 'email', 'Hi'))!;
    expect(await open(live)).toBe('open');
    expect(await record(db, live, rep.userId, 'handed_off', version)).toBeTruthy();

    await db.query("update public.sessions set followup_outcome = 'dropped' where id = $1", [live]);
    expect(await open(live)).toBe('closed');
    await expect(record(db, live, rep.userId, 'handed_off', version)).rejects.toThrow(
      /followup_closed/,
    );
    await db.query("update public.sessions set followup_outcome = 'replied' where id = $1", [live]);
    await expect(record(db, live, rep.userId, 'handed_off', version)).rejects.toThrow(
      /followup_closed/,
    );

    const booked = await lead(db, rep.userId, rep.eventId, rep.codes[9]!);
    const v2 = (await save(db, booked, rep.userId, 'email', 'Hi'))!;
    await record(db, booked, rep.userId, 'marked_booked', null);
    expect(await open(booked)).toBe('closed');
    await expect(record(db, booked, rep.userId, 'handed_off', v2)).rejects.toThrow(
      /followup_closed/,
    );

    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [live]);
    expect(await open(live)).toBeNull();
    expect(await record(db, live, rep.userId, 'handed_off', version)).toBeNull();
  });

  it('runbook rollback step leaves v0.3 one draft per lead: the newest LinkedIn or email, sent carried over', async () => {
    const runbook = readFileSync('docs/RELEASE-v0.4.0.md', 'utf8');
    const step = /## 2b\.[\s\S]*?```sql\n([\s\S]*?)```/.exec(runbook)![1]!;
    const id = await lead(db, rep.userId, rep.eventId, rep.codes[10]!);
    const older = (await save(db, id, rep.userId, 'email', 'Older email'))!;
    await save(db, id, rep.userId, 'linkedin', 'Newest linkedin');
    await save(db, id, rep.userId, 'whatsapp', 'Chat only');
    const at = (channel: string, minutes: number, sent: boolean) =>
      db.query(
        `update public.followup_drafts set generated_at = now() - make_interval(mins => $3),
                sent_at = case when $4 then now() else null end
          where session_id = $1 and channel = $2`,
        [id, channel, minutes, sent],
      );
    await at('email', 30, false);
    await at('linkedin', 20, false);
    await at('whatsapp', 10, true); // the newest of all, and the only one marked sent
    const handoff = (await record(db, id, rep.userId, 'handed_off', older))!;
    expect(handoff).toBeTruthy();

    await db.exec(step);
    await db.exec(step); // safe to run twice
    const left = await db.query(
      'select channel, draft_text, sent_at is not null as sent from public.followup_drafts where session_id = $1',
      [id],
    );
    expect(left.rows).toEqual([{ channel: 'linkedin', draft_text: 'Newest linkedin', sent: true }]);
    // v0.3's marking still works on the one row.
    expect(
      (await db.query('select public.mark_followup_sent($1, $2) as ok', [id, rep.userId])).rows,
    ).toEqual([{ ok: true }]);
  });

  it('cancels the reminder on reply, booking, opt-out, removal request, and deletes it with the lead', async () => {
    const replied = await lead(db, rep.userId, rep.eventId, rep.codes[4]!);
    const v1 = (await save(db, replied, rep.userId, 'email', 'Hi'))!;
    await remind(db, replied, rep.userId, v1);
    await remind(db, replied, rep.userId, v1); // replaces the first
    await record(db, replied, rep.userId, 'marked_replied', null);
    expect(await reminders(db, replied)).toEqual([
      { status: 'cancelled', ended_reason: 'replaced' },
      { status: 'cancelled', ended_reason: 'replied' },
    ]);
    // Closed: a new reminder is refused.
    await expect(remind(db, replied, rep.userId, v1)).rejects.toThrow(/followup_closed/);

    const booked = await lead(db, rep.userId, rep.eventId, rep.codes[5]!);
    const v2 = (await save(db, booked, rep.userId, 'sms', 'Hi'))!;
    await remind(db, booked, rep.userId, v2);
    expect(await record(db, booked, rep.userId, 'marked_booked', null)).toBeTruthy();
    expect(await reminders(db, booked)).toEqual([{ status: 'cancelled', ended_reason: 'booked' }]);
    expect(
      (
        await db.query(
          "select count(*)::int as n from public.bookings where session_id = $1 and status = 'confirmed'",
          [booked],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);

    const dropped = await lead(db, rep.userId, rep.eventId, rep.codes[6]!);
    const v3 = (await save(db, dropped, rep.userId, 'email', 'Hi'))!;
    await remind(db, dropped, rep.userId, v3);
    await db.query("update public.sessions set followup_outcome = 'dropped' where id = $1", [
      dropped,
    ]);
    expect(await reminders(db, dropped)).toEqual([
      { status: 'cancelled', ended_reason: 'opted_out' },
    ]);

    const removed = await lead(db, rep.userId, rep.eventId, rep.codes[7]!);
    const v4 = (await save(db, removed, rep.userId, 'email', 'Hi'))!;
    await remind(db, removed, rep.userId, v4);
    await record(db, removed, rep.userId, 'handed_off', v4);
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      removed,
    ]);
    expect(await reminders(db, removed)).toEqual([
      { status: 'cancelled', ended_reason: 'removed' },
    ]);
    // Pending removal: nothing new is written about them.
    expect(await save(db, removed, rep.userId, 'email', 'Again')).toBeNull();

    await db.query('select public.delete_session($1, $2)', [removed, rep.userId]);
    const left = await db.query(
      `select (select count(*)::int from public.followup_drafts where session_id = $1)
            + (select count(*)::int from public.followup_draft_versions where session_id = $1)
            + (select count(*)::int from public.followup_events where session_id = $1)
            + (select count(*)::int from public.followup_reminders where session_id = $1) as n`,
      [removed],
    );
    expect(left.rows).toEqual([{ n: 0 }]);
  });
});

it('backfills old drafts and sent/replied markers, keeps the no-tap draft single, and rolls back', async () => {
  const db = await createTestDb(migration);
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 3 });
    const a = await lead(db, userId, eventId, codes[0]!);
    const b = await lead(db, userId, eventId, codes[1]!);
    await db.query(
      "select public.save_followup_draft($1, 'linkedin', 'Hi Sam, good to meet you.')",
      [a],
    );
    await db.query('select public.mark_followup_sent($1, $2)', [a, userId]);
    await db.query("update public.sessions set followup_outcome = 'replied' where id = $1", [b]);

    const sql = readFileSync(`supabase/migrations/${migration}`, 'utf8');
    await db.exec(sql);

    const events = await db.query(
      `select e.kind, e.channel, e.backfilled, v.body
         from public.followup_events e left join public.followup_draft_versions v on v.id = e.draft_version_id
        order by e.kind`,
    );
    expect(events.rows).toEqual([
      { kind: 'marked_replied', channel: null, backfilled: true, body: null },
      {
        kind: 'marked_sent',
        channel: 'linkedin',
        backfilled: true,
        body: 'Hi Sam, good to meet you.',
      },
    ]);

    // The no-tap job still writes one draft per lead, now with its first version.
    const c = await lead(db, userId, eventId, codes[2]!);
    const first = await db.query("select public.save_followup_draft($1, 'email', 'Hi') as ok", [c]);
    const second = await db.query("select public.save_followup_draft($1, 'linkedin', 'Hi') as ok", [
      c,
    ]);
    expect([first.rows[0], second.rows[0]]).toEqual([{ ok: true }, { ok: false }]);
    expect(
      (
        await db.query(
          'select count(*)::int as n from public.followup_draft_versions where session_id = $1',
          [c],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);

    const rollback = sql
      .split('-- BEGIN ROLLBACK\n')[1]!
      .split('-- END ROLLBACK')[0]!
      .replace(/^-- ?/gm, '');
    await db.exec(rollback);
    expect((await db.query(`select to_regclass('public.followup_reminders') as t`)).rows).toEqual([
      { t: null },
    ]);
    expect(
      (await db.query("select public.save_followup_draft($1, 'email', 'Hi') as ok", [b])).rows,
    ).toEqual([{ ok: true }]);
  } finally {
    await db.close();
  }
});
