import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb, seedFixture } from './harness';

const migration = '20261210030000_followup_slice1.sql';

it('queues untouched no-tap leads and skips sent, closed and erasure-pending leads', async () => {
  const db = await createTestDb();
  try {
    const { userId, eventId, codes } = await seedFixture(db, { cards: 5 });
    const ids = codes.map(() => crypto.randomUUID());
    for (const [index, code] of codes.entries()) {
      await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
        ids[index],
        code,
        eventId,
        userId,
      ]);
    }
    await db.query(
      `update public.sessions
       set registered_at = now() - interval '25 hours', details_completed_at = now(),
           followup_sent_at = case when id = $1 then now() end,
           followup_outcome = case when id = $2 then 'replied' when id = $3 then 'dropped' end,
           erasure_requested_at = case when id = $4 then now() end
       where user_id = $5`,
      [...ids.slice(0, 4), userId],
    );

    expect((await db.query('select public.queue_no_tap_followups() as queued')).rows).toEqual([
      { queued: 1 },
    ]);
    expect(
      (
        await db.query(
          "select session_id from public.jobs where user_id = $1 and type = 'followup'",
          [userId],
        )
      ).rows,
    ).toEqual([{ session_id: ids[4] }]);
  } finally {
    await db.close();
  }
});

it('runs the published rollback and restores the queue definition and permissions', async () => {
  const db = await createTestDb(migration);
  try {
    const queue = () =>
      db.query(`select pg_get_functiondef(oid) as definition, proacl::text as acl
      from pg_proc where oid = 'public.queue_no_tap_followups(timestamptz)'::regprocedure`);
    const sql = readFileSync(`supabase/migrations/${migration}`, 'utf8');
    const rollback = sql
      .split('-- BEGIN ROLLBACK\n')[1]!
      .split('-- END ROLLBACK')[0]!
      .replace(/^-- ?/gm, '');
    const original = (await queue()).rows;
    await db.exec(sql);
    expect((await queue()).rows).not.toEqual(original);
    await db.exec(rollback);
    expect((await queue()).rows).toEqual(original);
    expect(
      (
        await db.query(`select to_regprocedure(
        'public.withdraw_prospect_request(uuid,uuid,text,text)'
      ) as withdraw`)
      ).rows,
    ).toEqual([{ withdraw: null }]);
  } finally {
    await db.close();
  }
});
