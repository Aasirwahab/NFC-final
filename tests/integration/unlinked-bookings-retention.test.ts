import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const NOW = '2026-12-08T00:00:00Z';

async function add(uid: string, startsAt: string | null, createdAt: string) {
  await db.query(
    `insert into public.bookings (provider_event_id, prospect_email, prospect_name, starts_at, created_at)
     values ($1, 'p@example.com', 'P', $2, $3)`,
    [uid, startsAt, createdAt],
  );
}

it('purges unlinked bookings older than 12 months, keeps recent ones', async () => {
  await add('old-start', '2025-06-01', '2026-11-01');
  await add('old-created-no-start', null, '2025-06-01');
  await add('recent-start', '2026-06-01', '2025-01-01');
  await add('recent-no-start', null, '2026-06-01');

  await db.query('select public.purge_expired_sessions(12, $1)', [NOW]);

  const rows = (
    await db.query<{ provider_event_id: string }>(
      'select provider_event_id from public.bookings order by 1',
    )
  ).rows.map((r) => r.provider_event_id);
  expect(rows).toEqual(['recent-no-start', 'recent-start']);
});

it('uses a fixed 12-month cutoff regardless of the session retention argument', async () => {
  await db.query('delete from public.bookings');
  await add('seven-months', '2026-05-01', '2026-05-01');
  await db.query('select public.purge_expired_sessions(6, $1)', [NOW]);
  const { rows } = await db.query('select 1 from public.bookings');
  expect(rows).toHaveLength(1);
});
