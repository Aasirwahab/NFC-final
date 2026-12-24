import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
let rep: string;
let other: string;
const create = (id: string, owner = rep) =>
  db.query('select public.create_rep_lead($1, $2)', [id, owner]);
const marker = (id: string) =>
  db.query('select session_id, user_id from public.deleted_session_markers where session_id = $1', [
    id,
  ]);

beforeAll(async () => {
  db = await createTestDb();
  rep = (await seedFixture(db, { cards: 0 })).userId;
  other = (await seedFixture(db, { cards: 0 })).userId;
});
afterAll(async () => db?.close());

it('accepts a revision-zero online edit on a legacy saved lead and replays it once', async () => {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  await create(id);
  await db.query('update sessions set details_completed_at = now() where id = $1', [id]);
  const args = [id, rep, token];
  await expect(
    db.query("select public.save_session_details($1, $2, '{}', false, 0, $3)", args),
  ).rejects.toMatchObject({ code: 'P5A03' });
  await expect(
    db.query("select public.save_session_details($1, $2, '{}', false, 0, $3, null)", args),
  ).rejects.toMatchObject({ code: 'P5A03' });
  expect(
    (
      await db.query(
        "select to_regprocedure('public.save_session_details(uuid,uuid,jsonb,boolean,integer,uuid)') as old",
      )
    ).rows,
  ).toEqual([{ old: null }]);
  const save = () =>
    db.query(
      `select (public.save_session_details($1, $2, '{"prospect_name":"Online"}', false, 0, $3, true)).details_revision as revision`,
      args,
    );
  expect((await save()).rows).toEqual([{ revision: 1 }]);
  expect((await save()).rows).toEqual([{ revision: 1 }]);
  expect(
    (
      await db.query(
        "select 1 from session_events where session_id = $1 and type = 'details_saved'",
        [id],
      )
    ).rows,
  ).toHaveLength(1);
});

describe('offline lead database contract', () => {
  it('creates once, uses the capture date for the event, and refuses a rep claiming another id', async () => {
    const id = crypto.randomUUID();
    const {
      rows: [event],
    } = await db.query<{ id: string; captured_at: string }>(
      `insert into events(user_id, name, event_date)
       values ($1, 'Capture date', current_date - 4)
       returning id, ((event_date + time '12:00') at time zone 'UTC')::text as captured_at`,
      [rep],
    );
    expect(event).toBeDefined();
    await db.query('select public.create_rep_lead($1, $2, $3)', [id, rep, event!.captured_at]);
    expect((await create(id)).rows).toEqual([{ create_rep_lead: id }]);
    await expect(create(id, other)).rejects.toMatchObject({ code: 'P5A02' });
    expect(
      (
        await db.query(
          'select id from sessions where id = $1 and event_id = $2 and registered_at = $3',
          [id, event!.id, event!.captured_at],
        )
      ).rows,
    ).toEqual([{ id }]);
    expect(
      (
        await db.query(
          "select 1 from session_events where session_id = $1 and type = 'registered'",
          [id],
        )
      ).rows,
    ).toHaveLength(1);
  });

  it.each(['delete', 'void', 'purge', 'prospect', 'prospect_grace', 'release', 'direct'] as const)(
    'records %s in the same transaction and rejects a late create or save',
    async (path) => {
      const fixture = await seedFixture(db, { cards: 1 });
      const id = crypto.randomUUID();
      if (path === 'prospect' || path === 'prospect_grace' || path === 'release') {
        await db.query("select public.tap_register_card($1, $2, $3, 'rep')", [
          id,
          fixture.codes[0],
          fixture.userId,
        ]);
      } else {
        await create(id, fixture.userId);
      }
      const args = [id, fixture.userId];
      switch (path) {
        case 'delete':
          await db.query('select public.delete_session($1,$2)', args);
          break;
        case 'void':
          await db.query('select public.void_session($1,$2)', args);
          break;
        case 'purge':
          await db.exec("select public.purge_expired_sessions(1, now() + interval '2 months')");
          break;
        case 'prospect':
          await db.query("select public.prospect_remove_session($1,$2,'answers')", args);
          break;
        case 'prospect_grace':
          await db.query("select public.prospect_remove_session($1,$2,'first_visit')", args);
          expect((await marker(id)).rows).toHaveLength(0);
          await db.exec("select public.purge_expired_sessions(1, now() + interval '8 days')");
          break;
        case 'release':
          await db.query('select public.release_card($1,$2)', args);
          break;
        case 'direct':
          await db.query('delete from sessions where id = $1', [id]);
          break;
      }
      expect((await marker(id)).rows).toEqual([{ session_id: id, user_id: fixture.userId }]);
      await expect(create(id, fixture.userId)).rejects.toMatchObject({ code: 'P5A01' });
      await expect(
        db.query("select public.save_session_details($1,$2,'{}',false,0,$3)", [
          id,
          other,
          crypto.randomUUID(),
        ]),
      ).rejects.toMatchObject({ code: 'P0002' });
      await expect(
        db.query("select public.save_session_details($1,$2,'{}',false)", args),
      ).rejects.toMatchObject({ code: 'P5A01' });
    },
  );

  it.each(['1 millisecond', '24 hours', '60 days'])(
    'uses statement time for a phone clock %s ahead',
    async (offset) => {
      const id = crypto.randomUUID();
      await db.exec(`
        do $$ begin
          perform public.create_rep_lead('${id}', '${rep}', statement_timestamp() + interval '${offset}');
          if not exists (
            select 1 from sessions where id = '${id}' and registered_at = statement_timestamp()
          ) then raise exception 'capture time was not clamped'; end if;
        end $$;
      `);
      expect((await create(id)).rows).toEqual([{ create_rep_lead: id }]);
    },
  );

  it.each(["statement_timestamp() - interval '720 hours'", "'infinity'", "'-infinity'"])(
    'rejects an invalid timestamp for a new lead but acknowledges a replay (%s)',
    async (timestamp) => {
      const attempt = (id: string) =>
        db.query(`select public.create_rep_lead($1,$2,${timestamp})`, [id, rep]);
      const id = crypto.randomUUID();
      await expect(attempt(id)).rejects.toMatchObject({ code: 'P5A04' });
      await create(id);
      expect((await attempt(id)).rows).toEqual([{ create_rep_lead: id }]);
    },
  );

  it('handles a foreign marker like an unknown id and keeps both owners’ deletions', async () => {
    const id = crypto.randomUUID();
    await create(id);
    await db.query('select public.delete_session($1,$2)', [id, rep]);
    expect((await create(id, other)).rows).toEqual([{ create_rep_lead: id }]);
    await db.query('select public.delete_session($1,$2)', [id, other]);
    for (const owner of [rep, other]) {
      await expect(create(id, owner)).rejects.toMatchObject({ code: 'P5A01' });
    }
    expect((await marker(id)).rows).toHaveLength(2);
  });

  it('keeps a populated event protected', async () => {
    const id = crypto.randomUUID();
    await create(id);
    await expect(
      db.query('delete from events where id = (select event_id from sessions where id = $1)', [id]),
    ).rejects.toMatchObject({ code: '23503' });
    expect((await marker(id)).rows).toHaveLength(0);
  });

  it('keeps the marker and deletion atomic on rollback', async () => {
    const id = crypto.randomUUID();
    await create(id);
    await db.transaction(async (tx) => {
      await tx.query('select public.delete_session($1,$2)', [id, rep]);
      expect(
        (await tx.query('select 1 from deleted_session_markers where session_id = $1', [id])).rows,
      ).toHaveLength(1);
      await tx.rollback();
    });
    expect((await marker(id)).rows).toHaveLength(0);
    expect((await create(id)).rows).toEqual([{ create_rep_lead: id }]);
  });

  it('serializes competing create and delete in both arrival orders', async () => {
    // PGlite queues calls on a single backend. Check both orders and verify the
    // actual transaction advisory lock in both RPCs using a before-row trigger.
    await db.exec(`
      create function test_offline_lock() returns trigger language plpgsql as $$
      declare
        session_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
        lock_key bigint := hashtextextended('session:' || session_id::text, 0);
      begin
        if not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
                         and classid::bigint = ((lock_key >> 32) & 4294967295)
                         and objid::bigint = (lock_key & 4294967295) and objsubid = 1) then
          raise exception 'missing transaction lock';
        end if;
        if tg_op = 'DELETE' then return old; end if;
        return new;
      end $$;
      create trigger test_offline_lock before insert or delete on sessions
        for each row execute function test_offline_lock();
    `);
    try {
      for (const deleteFirst of [false, true]) {
        const id = crypto.randomUUID();
        await create(id);
        const remove = () => db.query('select public.delete_session($1,$2)', [id, rep]);
        const results = await Promise.allSettled(
          deleteFirst ? [remove(), create(id)] : [create(id), remove()],
        );
        expect(results[0].status).toBe('fulfilled');
        if (deleteFirst)
          expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'P5A01' } });
        else expect(results[1].status).toBe('fulfilled');
        expect((await db.query('select id from sessions where id = $1', [id])).rows).toHaveLength(
          0,
        );
        expect((await marker(id)).rows).toHaveLength(1);
      }
    } finally {
      await db.exec(
        'drop trigger test_offline_lock on sessions; drop function test_offline_lock()',
      );
    }
  });

  it('replays committed saves and refuses to overwrite a newer server edit', async () => {
    const id = crypto.randomUUID();
    const token = crypto.randomUUID();
    await create(id);
    const save = () =>
      db.query(
        `select (public.save_session_details($1,$2,'{"prospect_name":"Offline"}',false,0,$3)).details_revision as revision`,
        [id, rep, token],
      );
    expect((await save()).rows).toEqual([{ revision: 1 }]);
    expect((await save()).rows).toEqual([{ revision: 1 }]);
    await db.query(`select public.save_session_details($1,$2,'{"prospect_name":"Newer"}',false)`, [
      id,
      rep,
    ]);
    await expect(save()).rejects.toMatchObject({ code: 'P5A03' });
    expect((await db.query('select prospect_name from sessions where id = $1', [id])).rows).toEqual(
      [{ prospect_name: 'Newer' }],
    );
  });

  it('expires old markers and cascades markers on account deletion', async () => {
    const { userId } = await seedFixture(db, { cards: 0 });
    const expired = crypto.randomUUID();
    const fresh = crypto.randomUUID();
    const live = crypto.randomUUID();
    for (const id of [expired, fresh, live]) await create(id, userId);
    for (const id of [expired, fresh])
      await db.query('select public.delete_session($1,$2)', [id, userId]);
    await db.query(
      "update deleted_session_markers set deleted_at = now() - interval '61 days' where session_id = $1",
      [expired],
    );
    await db.exec('select public.purge_expired_sessions(12)');
    expect((await marker(expired)).rows).toHaveLength(0);
    expect((await marker(fresh)).rows).toHaveLength(1);
    await db.query('delete from auth.users where id = $1', [userId]);
    expect((await marker(fresh)).rows).toHaveLength(0);
    expect((await marker(live)).rows).toHaveLength(0);
    expect((await db.query('select id from sessions where id = $1', [live])).rows).toHaveLength(0);
    await expect(create(live, userId)).rejects.toMatchObject({ code: '42501' });
  });

  it('purges at most the requested batch of expired markers, oldest first', async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    await db.query(
      `insert into deleted_session_markers(session_id, user_id, deleted_at)
       values ($1, $3, now() - interval '62 days'), ($2, $3, now() - interval '61 days')`,
      [...ids, rep],
    );
    await db.exec('select public.purge_expired_sessions(12, now(), 1)');
    expect((await marker(ids[0]!)).rows).toHaveLength(0);
    expect((await marker(ids[1]!)).rows).toHaveLength(1);
    expect((await db.query('select public.purge_backlog_exists(12) as due')).rows).toEqual([
      { due: true },
    ]);
  });

  it('takes the parent key-share lock without waiting inside the session trigger', async () => {
    // PGlite has one backend. Assert the explicit lock policy alongside the cascade test.
    const { rows } = await db.query<{ definition: string }>(
      "select pg_get_functiondef('public.mark_permanent_session_removal()'::regprocedure) as definition",
    );
    expect(rows[0]?.definition).toMatch(/for key share nowait/i);
  });

  it('contains only the marker fields and grants API access only to service role', async () => {
    expect(
      (
        await db.query(`select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'deleted_session_markers' order by ordinal_position`)
      ).rows,
    ).toEqual(['session_id', 'user_id', 'deleted_at'].map((column_name) => ({ column_name })));
    expect(
      (
        await db.query(
          "select relrowsecurity from pg_class where oid = 'public.deleted_session_markers'::regclass",
        )
      ).rows,
    ).toEqual([{ relrowsecurity: true }]);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await db.exec(`set role ${role}`);
      try {
        const query = db.query('select * from deleted_session_markers');
        if (role === 'service_role') await expect(query).resolves.toBeDefined();
        else await expect(query).rejects.toMatchObject({ code: '42501' });
      } finally {
        await db.exec('reset role');
      }
    }
  });
});
