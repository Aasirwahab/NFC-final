import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canonicalProfileUrl } from '@/lib/enrich/person/store';
import { createTestDb, seedFixture, type TestDb } from './harness';

vi.mock('@/lib/db/service', () => ({ serviceClient: vi.fn() }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => true }));

/** T-068: the lead_profile table and enqueue_profile_fetch, run against the real SQL. */

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const URL_A = 'https://www.linkedin.com/in/sam-example';
const URL_B = 'https://www.linkedin.com/in/sam-other';

async function lead() {
  const fx = await seedFixture(db, { cards: 1 });
  const sessionId = crypto.randomUUID();
  await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
    sessionId,
    fx.codes[0]!,
    fx.eventId,
    fx.userId,
    'Zaid',
    null,
  ]);
  return { ...fx, sessionId };
}

const setLink = (sessionId: string, url: string) =>
  db.query(`update public.sessions set linkedin_url = $2 where id = $1`, [sessionId, url]);

/** The save sets the session's link, then (after its response) the enqueue runs. */
const enqueue = async (l: { sessionId: string; userId: string }, url: string, save = true) => {
  if (save) await setLink(l.sessionId, url);
  return (
    await db.query<{ ok: boolean }>(`select public.enqueue_profile_fetch($1, $2, $3) as ok`, [
      l.sessionId,
      l.userId,
      url,
    ])
  ).rows[0]!.ok;
};

const jobs = async (sessionId: string) =>
  (
    await db.query<{ n: number }>(
      `select count(*)::int as n from public.jobs where session_id = $1 and type = 'profile_fetch'`,
      [sessionId],
    )
  ).rows[0]!.n;

describe('enqueue_profile_fetch', () => {
  it('refuses a link that is no longer the session link (a newer save will queue its own)', async () => {
    const l = await lead();
    await setLink(l.sessionId, URL_B);
    expect(await enqueue(l, URL_A, false)).toBe(false);
    expect(await jobs(l.sessionId)).toBe(0);
    // Same slug with a different case / trailing query still counts as the same link.
    await setLink(l.sessionId, 'https://uk.linkedin.com/in/Sam-Example/?trk=x');
    expect(await enqueue(l, URL_A, false)).toBe(true);
    // A longer slug that merely starts with it does not.
    const m = await lead();
    await setLink(m.sessionId, 'https://www.linkedin.com/in/sam-example-2');
    expect(await enqueue(m, URL_A, false)).toBe(false);
  });

  it('queues one row and one job', async () => {
    const l = await lead();
    expect(await enqueue(l, URL_A)).toBe(true);
    const row = await db.query<{ status: string; url: string }>(
      `select status, url from public.lead_profile where session_id = $1`,
      [l.sessionId],
    );
    expect(row.rows).toEqual([{ status: 'queued', url: URL_A }]);
    expect(await jobs(l.sessionId)).toBe(1);
  });

  it('is idempotent while queued, and never queues a link that already has an outcome', async () => {
    const l = await lead();
    await enqueue(l, URL_A);
    expect(await enqueue(l, URL_A)).toBe(true);
    expect(await jobs(l.sessionId)).toBe(1);
    await db.query(`update public.lead_profile set status = 'not_matched' where session_id = $1`, [
      l.sessionId,
    ]);
    await db.query(`update public.jobs set status = 'succeeded' where session_id = $1`, [
      l.sessionId,
    ]);
    expect(await enqueue(l, URL_A)).toBe(false);
    expect(await jobs(l.sessionId)).toBe(1);
  });

  it('a changed link clears the old facts and queues again', async () => {
    const l = await lead();
    await enqueue(l, URL_A);
    await db.query(
      `update public.lead_profile set status = 'done', profile_name = 'Sam', facts = '{"title":"CEO"}',
         fetched_at = now() where session_id = $1`,
      [l.sessionId],
    );
    await db.query(`update public.jobs set status = 'succeeded' where session_id = $1`, [
      l.sessionId,
    ]);
    expect(await enqueue(l, URL_B)).toBe(true);
    const row = await db.query(
      `select status, url, profile_name, facts, fetched_at from public.lead_profile where session_id = $1`,
      [l.sessionId],
    );
    expect(row.rows[0]).toEqual({
      status: 'queued',
      url: URL_B,
      profile_name: null,
      facts: {},
      fetched_at: null,
    });
  });

  it("refuses another rep's session and a removed link stays removed", async () => {
    const l = await lead();
    const other = await seedFixture(db, { cards: 1 });
    await expect(enqueue({ sessionId: l.sessionId, userId: other.userId }, URL_A)).rejects.toThrow(
      /session_not_found/,
    );
    await enqueue(l, URL_A);
    await db.query(`update public.lead_profile set status = 'removed' where session_id = $1`, [
      l.sessionId,
    ]);
    expect(await enqueue(l, URL_A)).toBe(false);
  });

  it('keeps a removed URL suppressed after the lead switches links', async () => {
    const l = await lead();
    const other = await seedFixture(db, { cards: 1 });
    const remove = async (userId: string) =>
      (
        await db.query<{ removed: boolean }>(
          'select public.remove_lead_profile($1, $2) as removed',
          [l.sessionId, userId],
        )
      ).rows[0]!.removed;
    await enqueue(l, URL_A);
    expect(await remove(other.userId)).toBe(false);
    expect(await remove(l.userId)).toBe(true);
    await db.query("update public.jobs set status = 'succeeded' where session_id = $1", [
      l.sessionId,
    ]);
    expect(await enqueue(l, URL_B)).toBe(true);
    await db.query("update public.jobs set status = 'succeeded' where session_id = $1", [
      l.sessionId,
    ]);
    expect(await enqueue(l, URL_A)).toBe(false);
    expect(await jobs(l.sessionId)).toBe(2);
  });

  it('is only callable by the service role', async () => {
    const l = await lead();
    await setLink(l.sessionId, URL_A); // as the owner role, BEFORE switching roles
    // Call the RPC itself: the denial must come from its execute grant, not from a table write.
    const call = () =>
      db.query<{ ok: boolean }>(`select public.enqueue_profile_fetch($1, $2, $3) as ok`, [
        l.sessionId,
        l.userId,
        URL_A,
      ]);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      try {
        await expect(call()).rejects.toThrow(
          /permission denied for function enqueue_profile_fetch/,
        );
        await expect(
          db.query('select public.remove_lead_profile($1, $2)', [l.sessionId, l.userId]),
        ).rejects.toThrow(/permission denied for function remove_lead_profile/);
      } finally {
        await db.exec('reset role');
      }
    }
    expect(await jobs(l.sessionId)).toBe(0);
    await db.exec('set role service_role');
    try {
      expect((await call()).rows[0]!.ok).toBe(true);
    } finally {
      await db.exec('reset role');
    }
    expect(await jobs(l.sessionId)).toBe(1);
  });

  it('compares the canonical link exactly: a stale link that contains the new one is refused', async () => {
    for (const stale of [
      'https://www.linkedin.com/in/other?next=/in/sam-example',
      'https://www.linkedin.com/in/other#/in/sam-example',
      'https://www.linkedin.com/in/other/in/sam-example',
      'https://www.linkedin.com/in/sam-example/other',
      'https://evil.example/in/sam-example',
      'https://notlinkedin.com/in/sam-example',
      'https://www.linkedin.com/in/sam-example%20x',
    ]) {
      const l = await lead();
      await setLink(l.sessionId, stale);
      expect(await enqueue(l, URL_A, false), stale).toBe(false);
      expect(await jobs(l.sessionId)).toBe(0);
    }
    expect(canonicalProfileUrl('https://www.linkedin.com/in/sam-example/other')).toBeNull();
    // The app's own canonical forms still match.
    for (const ok of [
      URL_A,
      ' https://linkedin.com/IN/SAM-example/ ',
      'https://www.linkedin.com/in/sam-example?trk=x',
      'https://www.linkedin.com/in/sam-example#about',
      'https://uk.linkedin.com/in/sam-example?trk=x',
    ]) {
      const l = await lead();
      await setLink(l.sessionId, ok);
      expect(canonicalProfileUrl(ok)).toBe(URL_A);
      expect(await enqueue(l, URL_A, false), ok).toBe(true);
    }
  });
});

describe('lead_profile checks and removal', () => {
  it('refuses a non-LinkedIn url, an unknown status and an oversized facts object', async () => {
    const l = await lead();
    const insert = (url: string, status = 'queued', facts = '{}') =>
      db.query(
        `insert into public.lead_profile (session_id, user_id, url, status, facts) values ($1, $2, $3, $4, $5::jsonb)`,
        [l.sessionId, l.userId, url, status, facts],
      );
    await expect(insert('https://evil.example/in/sam')).rejects.toThrow(/check/);
    await expect(insert('https://www.linkedin.com/in/')).rejects.toThrow(/check/);
    await expect(insert(URL_A, 'weird')).rejects.toThrow(/check/);
    await expect(insert(URL_A, 'queued', JSON.stringify({ x: 'a'.repeat(4001) }))).rejects.toThrow(
      /check/,
    );
    await expect(insert(URL_A, 'queued', '[]')).rejects.toThrow(/check/);
  });

  it('is removed with the session', async () => {
    const l = await lead();
    await enqueue(l, URL_A);
    await db.query(`select public.delete_session($1, $2)`, [l.sessionId, l.userId]);
    const left = await db.query(`select 1 from public.lead_profile where session_id = $1`, [
      l.sessionId,
    ]);
    expect(left.rows).toHaveLength(0);
  });
});

describe('RLS', () => {
  it('API roles hold no grant, and if one returned an owner would read only their own row', async () => {
    const a = await lead();
    const b = await lead();
    await enqueue(a, URL_A);
    await enqueue(b, URL_B);

    await db.exec('set role authenticated');
    try {
      await expect(db.query(`select 1 from public.lead_profile`)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await db.exec('reset role');
    }

    await db.exec('begin');
    try {
      await db.exec('grant select, insert, update, delete on public.lead_profile to authenticated');
      await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [a.userId]);
      await db.exec('set local role authenticated');
      const seen = await db.query<{ url: string }>(`select url from public.lead_profile`);
      expect(seen.rows).toEqual([{ url: URL_A }]);
      await expect(
        db.query(`insert into public.lead_profile (session_id, user_id, url) values ($1, $2, $3)`, [
          b.sessionId,
          a.userId,
          URL_B,
        ]),
      ).rejects.toThrow(/row-level security|violates|duplicate/);
    } finally {
      await db.exec('rollback');
    }
  });
});

describe('explicit retry_profile_fetch', () => {
  const retry = async (l: { sessionId: string; userId: string }, url = URL_A) =>
    (
      await db.query<{ ok: boolean }>('select public.retry_profile_fetch($1,$2,$3) as ok', [
        l.sessionId,
        l.userId,
        url,
      ])
    ).rows[0]!.ok;
  it('starts a missing lookup once and refuses a foreign rep, live job or pending removal', async () => {
    const l = await lead();
    await setLink(l.sessionId, URL_A);
    expect(await retry({ ...l, userId: crypto.randomUUID() })).toBe(false);
    expect(await retry(l, URL_B)).toBe(false);
    expect(await retry(l)).toBe(true);
    expect(await retry(l)).toBe(false);
    expect(await jobs(l.sessionId)).toBe(1);
    const other = await lead();
    await setLink(other.sessionId, URL_A);
    await db.query('update public.sessions set erasure_requested_at=now() where id=$1', [
      other.sessionId,
    ]);
    expect(await retry(other)).toBe(false);
  });
  it.each(['error', 'skipped', 'done', 'not_matched', 'removed'])(
    'enforces outcome %s and rolls back stale retries',
    async (status) => {
      const l = await lead();
      await setLink(l.sessionId, URL_A);
      await db.query(
        "insert into public.lead_profile(session_id,user_id,url,status,updated_at) values($1,$2,$3,$4,now()-interval '5 minutes')",
        [l.sessionId, l.userId, URL_A, status],
      );
      await setLink(l.sessionId, URL_B);
      expect(await retry(l)).toBe(false);
      expect(
        (
          await db.query('select status from public.lead_profile where session_id=$1', [
            l.sessionId,
          ])
        ).rows[0],
      ).toMatchObject({ status });
      await setLink(l.sessionId, URL_A);
      expect(await retry(l)).toBe(['error', 'skipped'].includes(status));
      expect(await retry(l)).toBe(false);
    },
  );
  it('leaves fresh errors alone and refuses an authenticated direct call', async () => {
    const l = await lead();
    await setLink(l.sessionId, URL_A);
    await db.query(
      "insert into public.lead_profile(session_id,user_id,url,status) values($1,$2,$3,'error')",
      [l.sessionId, l.userId, URL_A],
    );
    expect(await retry(l)).toBe(false);
    await db.exec('set role authenticated');
    try {
      await expect(retry(l)).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('reset role');
    }
  });
});
