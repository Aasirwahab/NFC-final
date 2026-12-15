import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

/** Privacy page: pilot requests are kept 12 months from last activity; approved rows stay. */

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const NOW = '2026-12-08T00:00:00Z';

async function add(email: string, when: string, approved: boolean) {
  // updated_at is set by a trigger on update only; inserting explicit values is fine.
  await db.query(
    `insert into public.early_access_requests (name, email, created_at, updated_at, approved_at, approved_by)
     values ('T', $1, $2, $2, $3, $4)`,
    [email, when, approved ? when : null, approved ? 'staff@example.com' : null],
  );
}

const emails = async () =>
  (
    await db.query<{ email: string }>(
      'select email from public.early_access_requests order by email',
    )
  ).rows.map((r) => r.email);

describe('early_access_requests retention', () => {
  it('purges stale unapproved requests, keeps recent ones and every approved row', async () => {
    await add('old-pending@example.com', '2025-06-01', false);
    await add('old-approved@example.com', '2025-06-01', true);
    await add('recent-pending@example.com', '2026-06-01', false);
    // Last activity counts: an old request touched recently is kept.
    await add('touched@example.com', '2025-06-01', false);
    await db.query(
      `update public.early_access_requests set role = 'x', updated_at = '2026-11-01'
        where email = 'touched@example.com'`,
    );
    // Exactly at the boundary stays (strictly older than 12 months is purged).
    await add('boundary@example.com', '2025-12-08T00:00:00Z', false);

    await db.query('select public.purge_expired_sessions(12, $1)', [NOW]);

    expect(await emails()).toEqual([
      'boundary@example.com',
      'old-approved@example.com',
      'recent-pending@example.com',
      'touched@example.com',
    ]);
  });

  it('uses a fixed 12-month cutoff, not the session retention setting', async () => {
    await db.query('delete from public.early_access_requests');
    await add('seven-months@example.com', '2026-05-01', false);
    await add('thirteen-months@example.com', '2025-11-01', false);
    await db.query('select public.purge_expired_sessions(6, $1)', [NOW]);
    expect(await emails()).toEqual(['seven-months@example.com']);
  });

  it('an activity touch (repeat submission) keeps a pending request, approval untouched', async () => {
    await db.query('delete from public.early_access_requests');
    await add('resubmitted@example.com', '2025-06-01', false);
    await db.query(
      `update public.early_access_requests set updated_at = '2026-12-01'
        where email = 'resubmitted@example.com' and approved_at is null`,
    );
    await db.query('select public.purge_expired_sessions(12, $1)', [NOW]);
    expect(await emails()).toEqual(['resubmitted@example.com']);
    const { rows } = await db.query<{ approved_at: string | null }>(
      "select approved_at from public.early_access_requests where email = 'resubmitted@example.com'",
    );
    expect(rows[0]!.approved_at).toBeNull();
  });

  it('still returns the number of sessions purged', async () => {
    const { rows } = await db.query<{ purge_expired_sessions: number }>(
      'select public.purge_expired_sessions(12, $1)',
      [NOW],
    );
    expect(rows[0]!.purge_expired_sessions).toBe(0);
  });
});
