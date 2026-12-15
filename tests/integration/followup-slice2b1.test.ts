import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

const prefsMigration = '20261210070000_followup_prefs.sql';
const linkedinMigration = '20261210071000_prospect_request_linkedin.sql';
const hash = 'a'.repeat(64);
const profile = 'https://www.linkedin.com/in/tom-hargreaves';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function lead() {
  const fixture = await seedFixture(db, { cards: 1 });
  const sessionId = crypto.randomUUID();
  await db.query(`select * from public.register_card($1, $2, $3, $4, 'Rep', null)`, [
    sessionId,
    fixture.codes[0],
    fixture.eventId,
    fixture.userId,
  ]);
  await db.query('update public.sessions set first_viewed_at = now() where id = $1', [sessionId]);
  return { ...fixture, sessionId };
}
// The request is checked against the rep's current channels, so each ask first switches on the
// channel it is about (a rep can offer at most three, so not every channel at once).
const ask = async (sessionId: string, channel: string, contact: string, requester = hash) => {
  await db.query(
    `update public.profiles set followup_prefs = jsonb_build_object('v', 1, 'channels', jsonb_build_array($2::text), 'phone_off', $2 <> 'call')
      where id = (select user_id from public.sessions where id = $1)`,
    [sessionId, channel],
  );
  return rawAsk(sessionId, channel, contact, requester);
};
const rawAsk = (sessionId: string, channel: string, contact: string, requester = hash) =>
  db.query<{ id: string; channel: string; contact_value: string }>(
    `select * from public.replace_prospect_request($1, $2, $3, $4, null, '2026-12-10-v2', $5, null)`,
    [sessionId, channel === 'call' ? 'call' : 'details', channel, contact, requester],
  );
const setPrefs = (userId: string, prefs: unknown) =>
  db.query('update public.profiles set followup_prefs = $2::jsonb where id = $1', [
    userId,
    JSON.stringify(prefs),
  ]);

describe('profiles.followup_prefs shape', () => {
  it('is nullable and defaults to null for existing reps', async () => {
    const { userId } = await seedFixture(db);
    expect(
      (await db.query('select followup_prefs from public.profiles where id = $1', [userId])).rows,
    ).toEqual([{ followup_prefs: null }]);
  });

  it('accepts a version 1 object with up to 3 distinct known channels', async () => {
    const { userId } = await seedFixture(db);
    for (const prefs of [
      { v: 1, channels: [], phone_off: true },
      { v: 1, channels: ['linkedin', 'whatsapp', 'email'], phone_off: true },
      { v: 1, channels: ['call', 'text'], phone_off: false },
    ])
      await setPrefs(userId, prefs);
    await db.query('update public.profiles set followup_prefs = null where id = $1', [userId]);
  });

  it.each([
    [
      'too many channels',
      { v: 1, channels: ['linkedin', 'whatsapp', 'email', 'text'], phone_off: true },
    ],
    ['a repeated channel', { v: 1, channels: ['email', 'email'], phone_off: true }],
    ['an unknown channel', { v: 1, channels: ['fax'], phone_off: true }],
    ['a non-string channel', { v: 1, channels: [1], phone_off: true }],
    ['channels not an array', { v: 1, channels: 'email', phone_off: true }],
    ['a wrong version', { v: 2, channels: ['email'], phone_off: true }],
    ['no version', { channels: ['email'], phone_off: true }],
    ['phone_off not a boolean', { v: 1, channels: ['email'], phone_off: 'yes' }],
    ['a missing phone_off', { v: 1, channels: ['email'] }],
    ['an extra key', { v: 1, channels: ['email'], phone_off: true, note: 'x' }],
    ['an array', []],
    ['a string', 'email'],
  ])('rejects %s', async (_name, prefs) => {
    const { userId } = await seedFixture(db);
    await expect(setPrefs(userId, prefs)).rejects.toThrow(/profiles_followup_prefs_check/);
  });
});

describe('the channel is rechecked inside the write', () => {
  it('refuses a channel the rep has switched off, and the defaults when prefs are unset', async () => {
    const { sessionId, userId } = await lead();
    // Unset prefs = LinkedIn, WhatsApp, Email, Phone off.
    await expect(rawAsk(sessionId, 'call', '+442079460958')).rejects.toThrow(/channel_not_offered/);
    await expect(rawAsk(sessionId, 'text', '+447700900123')).rejects.toThrow(/channel_not_offered/);
    expect((await rawAsk(sessionId, 'email', 'a@example.com')).rows[0]).toMatchObject({
      channel: 'email',
    });
    await setPrefs(userId, { v: 1, channels: ['whatsapp'], phone_off: true });
    await expect(rawAsk(sessionId, 'email', 'a@example.com')).rejects.toThrow(
      /channel_not_offered/,
    );
    await setPrefs(userId, { v: 1, channels: ['call', 'email'], phone_off: false });
    expect((await rawAsk(sessionId, 'call', '+442079460958')).rows[0]).toMatchObject({
      channel: 'call',
    });
  });

  it('reads the profile row FOR SHARE, so a Settings save and a request cannot interleave', () => {
    // PGlite has one connection, so it cannot race two sessions: assert the lock is taken after
    // the session lock and before any write (checked against a real Postgres by hand).
    const sql = readFileSync(
      'supabase/migrations/20261210110000_request_channel_recheck.sql',
      'utf8',
    );
    const body = sql.slice(
      sql.indexOf('create or replace function public.replace_prospect_request'),
    );
    const at = (needle: string) => body.indexOf(needle);
    expect(at('from public.profiles where id = v_session.user_id for share')).toBeGreaterThan(
      at('for update'),
    );
    expect(at('for share')).toBeLessThan(at('insert into public.prospect_requests'));
    expect(at('channel_not_offered')).toBeLessThan(at('insert into public.prospect_requests'));
  });

  it('keeps Phone off and the absence of call in step', async () => {
    const { userId } = await lead();
    await expect(
      setPrefs(userId, { v: 1, channels: ['linkedin'], phone_off: false }),
    ).rejects.toThrow(/profiles_followup_prefs_phone_check/);
    await expect(
      setPrefs(userId, { v: 1, channels: ['call', 'linkedin'], phone_off: true }),
    ).rejects.toThrow(/profiles_followup_prefs_phone_check/);
    await setPrefs(userId, { v: 1, channels: ['call', 'linkedin'], phone_off: false });
    await setPrefs(userId, { v: 1, channels: [], phone_off: true });
  });
});

describe('upgrading rows the earlier checks allowed', () => {
  it('reconciles contradictory Phone prefs, and keeps a LinkedIn slug the old CHECK accepted', async () => {
    const old = await createTestDb('20261210110000');
    try {
      const prefsOf = async (prefs: unknown) => {
        const { userId, eventId, codes } = await seedFixture(old, { cards: 1 });
        await old.query('update public.profiles set followup_prefs = $2::jsonb where id = $1', [
          userId,
          JSON.stringify(prefs),
        ]);
        return { userId, eventId, code: codes[0]! };
      };
      const hidden = await prefsOf({ v: 1, channels: ['call', 'email'], phone_off: true });
      const shown = await prefsOf({ v: 1, channels: ['email'], phone_off: false });
      const fine = await prefsOf({ v: 1, channels: ['call', 'email'], phone_off: false });

      // A long slug the earlier API and CHECK accepted, in a request that is now withdrawn.
      const sessionId = crypto.randomUUID();
      await old.query(`select * from public.register_card($1, $2, $3, $4, 'Rep', null)`, [
        sessionId,
        fine.code,
        fine.eventId,
        fine.userId,
      ]);
      await old.query('update public.sessions set first_viewed_at = now() where id = $1', [
        sessionId,
      ]);
      const longLink = `https://www.linkedin.com/in/${'a'.repeat(150)}`;
      await old.query(
        `select * from public.replace_prospect_request($1, 'details', 'linkedin', $2, null, '2026-12-10-v2', $3, null)`,
        [sessionId, longLink, hash],
      );

      await old.exec(
        readFileSync('supabase/migrations/20261210110000_request_channel_recheck.sql', 'utf8'),
      );
      const read = async (userId: string) =>
        (
          await old.query<{ p: unknown }>(
            'select followup_prefs as p from public.profiles where id = $1',
            [userId],
          )
        ).rows[0]!.p;
      expect(await read(hidden.userId)).toEqual({ v: 1, channels: ['email'], phone_off: true });
      expect(await read(shown.userId)).toEqual({ v: 1, channels: ['email'], phone_off: true });
      expect(await read(fine.userId)).toEqual({
        v: 1,
        channels: ['call', 'email'],
        phone_off: false,
      });
      const kept = await old.query<{ contact_value: string }>(
        'select contact_value from public.prospect_requests where session_id = $1',
        [sessionId],
      );
      expect(kept.rows).toEqual([{ contact_value: longLink }]);
    } finally {
      await old.close();
    }
  });
});

describe('LinkedIn prospect requests', () => {
  it('accepts a canonical /in/ profile link and rejects any other LinkedIn-channel contact', async () => {
    const { sessionId } = await lead();
    expect((await ask(sessionId, 'linkedin', profile)).rows[0]).toMatchObject({
      channel: 'linkedin',
      contact_value: profile,
    });
    for (const bad of [
      'https://www.linkedin.com/company/acme',
      'https://www.linkedin.com/redir/redirect?url=https://evil.example',
      'https://uk.linkedin.com/in/tom',
      'http://www.linkedin.com/in/tom',
      'https://www.linkedin.com/in/tom/details',
      'https://www.linkedin.com/in/',
      'linkedin.com/in/tom',
      'a@example.com',
      '+447700900123',
    ])
      await expect(ask(sessionId, 'linkedin', bad), bad).rejects.toThrow(
        /prospect_requests_contact_format/,
      );
  });

  it('does not let a LinkedIn link stand in for another channel', async () => {
    const { sessionId } = await lead();
    for (const channel of ['email', 'text', 'whatsapp', 'call'])
      await expect(ask(sessionId, channel, profile), channel).rejects.toThrow(
        /prospect_requests_contact_format/,
      );
  });

  it('still accepts the earlier channels', async () => {
    const { sessionId } = await lead();
    await ask(sessionId, 'email', 'a@example.com');
    await ask(sessionId, 'text', '+447700900123');
    await ask(sessionId, 'whatsapp', '+14155550123');
    await ask(sessionId, 'call', '+442079460958');
    expect(
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.prospect_requests where session_id = $1 and status = 'open'",
          [sessionId],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });

  it('refuses an erased, closed or unready lead exactly as before', async () => {
    const erased = await lead();
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      erased.sessionId,
    ]);
    await expect(ask(erased.sessionId, 'linkedin', profile)).rejects.toThrow(/request_not_ready/);

    const closed = await lead();
    await db.query("update public.sessions set followup_outcome = 'replied' where id = $1", [
      closed.sessionId,
    ]);
    await expect(ask(closed.sessionId, 'linkedin', profile)).rejects.toThrow(/request_closed/);

    const given = await lead();
    await ask(given.sessionId, 'linkedin', profile);
    await expect(ask(given.sessionId, 'email', 'a@example.com', 'b'.repeat(64))).rejects.toThrow(
      /request_given/,
    );
    expect(
      (
        await db.query<{ n: number }>(
          'select count(*)::int as n from public.prospect_requests where session_id = $1',
          [erased.sessionId],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });

  it('withdraws a LinkedIn request with the requester proof, and refuses after erasure', async () => {
    const { sessionId } = await lead();
    const saved = (await ask(sessionId, 'linkedin', profile)).rows[0]!;
    const withdraw = (requester: string) =>
      db.query<{ id: string; status: string }>(
        'select * from public.withdraw_prospect_request($1, $2, $3, $4)',
        [sessionId, saved.id, requester, 'z'.repeat(64)],
      );
    expect((await withdraw('b'.repeat(64))).rows[0]?.id ?? null).toBeNull();
    expect((await withdraw(hash)).rows[0]).toMatchObject({ id: saved.id, status: 'withdrawn' });
    expect((await withdraw(hash)).rows[0]).toMatchObject({ status: 'withdrawn' });

    const erased = await lead();
    const open = (await ask(erased.sessionId, 'linkedin', profile)).rows[0]!;
    await db.query('update public.sessions set erasure_requested_at = now() where id = $1', [
      erased.sessionId,
    ]);
    const after = await db.query<{ id: string }>(
      'select * from public.withdraw_prospect_request($1, $2, $3, $4)',
      [erased.sessionId, open.id, hash, 'z'.repeat(64)],
    );
    expect(after.rows[0]?.id ?? null).toBeNull();
  });
});

describe('the published rollbacks', () => {
  const rollback = (file: string) =>
    readFileSync(`supabase/migrations/${file}`, 'utf8')
      .split('-- BEGIN ROLLBACK\n')[1]!
      .split('-- END ROLLBACK')[0]!
      .replace(/^-- ?/gm, '');

  it('removes the prefs column and its check', async () => {
    const own = await createTestDb();
    try {
      await own.exec(rollback(prefsMigration));
      expect(
        (
          await own.query(
            `select 1 from information_schema.columns
              where table_name = 'profiles' and column_name = 'followup_prefs'`,
          )
        ).rows,
      ).toEqual([]);
      expect(
        (await own.query("select to_regprocedure('public.followup_prefs_valid(jsonb)') as f")).rows,
      ).toEqual([{ f: null }]);
    } finally {
      await own.close();
    }
  });

  it('returns requests to the four earlier channels', async () => {
    const own = await createTestDb();
    try {
      await own.exec(rollback(linkedinMigration));
      await expect(
        own.query(
          `insert into public.prospect_requests(session_id, kind, channel, contact_value, consent_version, requester_token_hash)
           values (gen_random_uuid(), 'details', 'linkedin', $1, 'v', $2)`,
          [profile, hash],
        ),
      ).rejects.toThrow(/prospect_requests_channel_check/);
    } finally {
      await own.close();
    }
  });
});
