import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';
import { COLOUR_PALETTE, colourForSequence } from '@/lib/domain/colours';

/**
 * Phase 1 done-when (spec §26):
 *   - a self-tap registers, and tapping the same card twice shows the existing
 *     session rather than creating a second
 *   - a direct attempt to insert a second active session for one card is
 *     REJECTED BY THE DATABASE
 *
 * These are the invariants §9.5 says the schema must enforce, because the
 * application will be written partly by AI assistants over months and the schema
 * is the thing that cannot be talked out of a rule.
 */

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

describe('migrations', () => {
  it('create every table the spec names', async () => {
    const { rows } = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`,
    );
    const tables = rows.map((r) => r.table_name);

    expect(tables).toEqual([
      'autopilot_dispatches',
      'autopilot_events',
      'autopilot_sends',
      'autopilot_settings',
      'bookings',
      'business_profiles',
      'card_batches',
      'card_leads',
      'card_orders',
      'cards',
      'chat_messages',
      'chat_unanswered',
      'crm_connections',
      'crm_exported',
      'crm_oauth',
      'crm_sync',
      'deleted_session_markers',
      'do_not_contact',
      'early_access_requests',
      'email_finder_budget',
      'email_finder_suppressions',
      'erased_booking_uids',
      'event_digests',
      'events',
      'followup_draft_versions',
      'followup_drafts',
      'followup_events',
      'followup_reminders',
      'jobs',
      'joined_lead_captures',
      'knowledge_base',
      'lead_email_finder',
      'lead_profile',
      'mailbox_connections',
      'pitch_ratings',
      'playbook_entries',
      'profiles',
      'prospect_removals',
      'prospect_requests',
      'rep_setup',
      'screen_card_codes',
      'session_events',
      'sessions',
      'showcase_items',
      'showcase_quote',
      'staff_alerts',
      'staff_audit_log',
      'team_event_links',
      'team_events',
      'team_invites',
      'team_leads',
      'team_members',
      'team_report_links',
      'team_switch',
      'teams',
      'weekly_digests',
    ]);
  });

  it('enable row level security on every table (§11.6)', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by c.relname`,
    );

    const withoutRls = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    expect(withoutRls).toEqual([]);
  });

  it('grant the anon role nothing in the public schema (§11.6)', async () => {
    const { rows } = await db.query<{ table_name: string; privilege_type: string }>(
      `select table_name, privilege_type
         from information_schema.role_table_grants
        where grantee = 'anon' and table_schema = 'public'`,
    );

    // There is no path by which a browser reads the sessions table directly, and
    // that is what makes prospect names and personal notes safe.
    expect(rows).toEqual([]);
  });

  it('grant authenticated no table or sequence privilege in public (T-017)', async () => {
    // RLS says "a rep may write their own rows"; the app never wants that path.
    // Every write goes through the service role, which skips the app's
    // validation, caps, review holds and job queue if a rep could do it directly.
    // pg_class + has_any_column_privilege also catches materialised views,
    // column-level grants and grants inherited from PUBLIC.
    const tables = await db.query<{ table_name: string; privilege_type: string }>(
      `select c.relname as table_name, priv as privilege_type
         from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              unnest(array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) priv
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and (has_any_column_privilege('authenticated', c.oid, priv)
            or has_any_column_privilege('anon', c.oid, priv))
       union all
       select c.relname, priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              unnest(array['DELETE', 'TRUNCATE', 'TRIGGER']) priv
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and (has_table_privilege('authenticated', c.oid, priv)
            or has_table_privilege('anon', c.oid, priv))`,
    );
    expect(tables.rows).toEqual([]);

    const sequences = await db.query<{ relname: string; p: string }>(
      `select c.relname, priv as p
         from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              unnest(array['USAGE', 'SELECT', 'UPDATE']) priv
        where n.nspname = 'public' and c.relkind = 'S'
          and (has_sequence_privilege('authenticated', c.oid, priv)
            or has_sequence_privilege('anon', c.oid, priv))`,
    );
    expect(sequences.rows).toEqual([]);
  });

  it('revokes showcase table privileges explicitly, even if a creator granted them (T-017)', async () => {
    // A table made by supabase_admin gets Supabase's stock grants. The migration must
    // take them away by name rather than rely on default privileges.
    const tables = ['showcase_items', 'showcase_quote'];
    for (const t of tables) {
      await db.exec(`grant all on public.${t} to anon, authenticated`);
    }
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261208090000_showcase_revoke_grants.sql'),
      'utf8',
    );
    await db.exec(sql);
    const { rows } = await db.query<{ t: string; p: string }>(
      `select c.relname as t, priv as p
         from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) priv
        where n.nspname = 'public' and c.relname = any($1)
          and (has_table_privilege('authenticated', c.oid, priv)
            or has_table_privilege('anon', c.oid, priv))`,
      [tables],
    );
    expect(rows).toEqual([]);
    const svc = await db.query<{ ok: boolean }>(
      `select has_table_privilege('service_role', 'public.showcase_items', 'INSERT') as ok`,
    );
    expect(svc.rows[0]!.ok).toBe(true);
  });

  it('refuses direct writes from a signed-in rep on the key tables (T-017)', async () => {
    const f = await seedFixture(db, { cards: 2 });
    const sessionId = crypto.randomUUID();
    const reg = await db.query(`select * from public.register_card($1, $2, $3, $4, 'rep', null)`, [
      sessionId,
      f.codes[0],
      f.eventId,
      f.userId,
    ]);
    expect(reg.rows).toHaveLength(1);

    const attempts = [
      `insert into public.sessions (user_id) values ('${f.userId}')`,
      `update public.sessions set prospect_name = 'x' where id = '${sessionId}'`,
      `delete from public.sessions where id = '${sessionId}'`,
      `insert into public.cards (user_id, code) values ('${f.userId}', 'ZZZZZZZZ')`,
      `update public.cards set status = status where code = '${f.codes[1]}'`,
      `delete from public.cards where code = '${f.codes[1]}'`,
      `update public.profiles set full_name = 'x' where id = '${f.userId}'`,
      `delete from public.profiles where id = '${f.userId}'`,
      `insert into public.bookings (session_id) values ('${sessionId}')`,
      `update public.bookings set status = status`,
      `delete from public.bookings`,
      `insert into public.chat_messages (session_id) values ('${sessionId}')`,
      `update public.chat_messages set role = role`,
      `delete from public.chat_messages`,
      `truncate public.chat_messages`,
    ];

    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [f.userId]);
    await db.query(`set role authenticated`);
    try {
      for (const sql of attempts) {
        await expect(db.query(sql), sql).rejects.toThrow(/permission denied/i);
      }
      // Reads are refused too: the app reads nothing as the user.
      await expect(db.query(`select * from public.sessions`)).rejects.toThrow(/permission denied/i);
    } finally {
      await db.query(`reset role`);
      await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    }
  });

  it('keeps the service role able to read, write and call RPCs (T-017)', async () => {
    const f = await seedFixture(db, { cards: 2 });
    await db.query(`set role service_role`);
    try {
      await db.query(`update public.profiles set full_name = 'Service' where id = $1`, [f.userId]);
      await db.query(`insert into public.cards (user_id, code) values ($1, 'SVCROLE1')`, [
        f.userId,
      ]);
      const read = await db.query<{ full_name: string }>(
        `select full_name from public.profiles where id = $1`,
        [f.userId],
      );
      expect(read.rows[0]!.full_name).toBe('Service');
      // An RPC the routes call, end to end, as the service role.
      const reg = await db.query(
        `select * from public.register_card($1, $2, $3, $4, 'rep', null)`,
        [crypto.randomUUID(), f.codes[0], f.eventId, f.userId],
      );
      expect(reg.rows).toHaveLength(1);
      await db.query(`delete from public.cards where code = 'SVCROLE1'`);
    } finally {
      await db.query(`reset role`);
    }
  });

  it('let no API role execute any function in public (§9.2)', async () => {
    // Every function here is reachable at /rest/v1/rpc/<name> by any role that
    // can execute it. Five of them are SECURITY DEFINER and take a p_user_id
    // argument, so executable-by-anon means "anyone can register, edit, void or
    // overwrite the pitch on any session". Only route handlers holding the
    // service role may call them.
    //
    // This test exists because the first version of the migrations revoked from
    // PUBLIC only, which misses Supabase's explicit grants to anon and
    // authenticated. It passed here and failed on the live project.
    const { rows } = await db.query<{ fn: string; anon: boolean; authenticated: boolean }>(
      `select p.proname as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
        order by p.proname`,
    );

    expect(rows.length).toBeGreaterThan(0);
    const exposed = rows.filter((r) => r.anon || r.authenticated);
    expect(exposed.map((r) => `${r.fn} anon=${r.anon} authenticated=${r.authenticated}`)).toEqual(
      [],
    );
  });

  it('keep a function added by a FUTURE migration locked down too', async () => {
    // The default privileges are what stop the next migration from reopening
    // the hole by forgetting a revoke. Simulate that next migration.
    await db.exec(`
      create function public.future_helper() returns int
      language sql security definer set search_path = public, pg_temp
      as $fn$ select 1 $fn$;
      create table public.future_table (id bigserial primary key);
    `);

    const fn = await db.query<{ anon: boolean; authenticated: boolean }>(
      `select has_function_privilege('anon', 'public.future_helper()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.future_helper()', 'execute')
                as authenticated`,
    );
    expect(fn.rows[0]).toEqual({ anon: false, authenticated: false });

    const table = await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.role_table_grants
        where grantee in ('anon', 'authenticated') and table_name = 'future_table'`,
    );
    expect(table.rows[0]!.n).toBe(0);

    const seq = await db.query<{ anon: boolean; authenticated: boolean }>(
      `select has_sequence_privilege('anon', 'public.future_table_id_seq', 'USAGE') as anon,
              has_sequence_privilege('authenticated', 'public.future_table_id_seq', 'USAGE')
                as authenticated`,
    );
    expect(seq.rows[0]).toEqual({ anon: false, authenticated: false });

    await db.exec(`drop function public.future_helper(); drop table public.future_table;`);
  });

  it('still let the service role execute every RPC the routes call', async () => {
    const rpcs = [
      'register_card',
      // The online and offline signatures both have to stay available.
      'create_rep_lead',
      'create_rep_lead',
      'save_session_details',
      'save_session_details',
      'void_session',
      'record_prospect_view',
      'claim_jobs',
      'complete_job',
      'fail_job',
      'reap_jobs',
      'autopilot_recover_stale',
      'restart_job',
      'yield_job',
      'complete_enrichment',
      'set_rep_pitch',
      'approve_pitch',
      'rate_pitch',
      'claim_chat_response',
      'release_chat_response',
      'record_chat_turn',
      'answer_chat_question',
      'record_booking',
      'record_booking',
      'confirm_prospect_website',
      'requeue_enrichment',
      'queue_event_digests',
      'release_card',
      'queue_no_tap_followups',
      'save_followup_draft',
      'mark_followup_sent',
      'delete_session',
      'purge_expired_sessions',
      'enable_review_before_live',
    ];
    const { rows } = await db.query<{ fn: string; ok: boolean }>(
      `select p.proname as fn, has_function_privilege('service_role', p.oid, 'execute') as ok
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = any($1)`,
      [rpcs],
    );
    expect(rows.filter((r) => !r.ok).map((r) => r.fn)).toEqual([]);
    expect(rows.map((r) => r.fn).sort()).toEqual(rpcs.sort());
    const overload = 'public.record_booking(text,text,uuid,timestamptz,text,text,text,text)';
    const grants = await db.query(
      `select has_function_privilege('service_role', $1::regprocedure, 'execute') as service,
              has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
              has_function_privilege('authenticated', $1::regprocedure, 'execute') as authenticated,
              exists (
                select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                 where p.oid = $1::regprocedure and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
              ) as public`,
      [overload],
    );
    expect(grants.rows).toEqual([
      { service: true, anon: false, authenticated: false, public: false },
    ]);
  });

  it('evaluate auth.uid() once per query in every policy (Supabase lint 0003)', async () => {
    // A bare auth.uid() in a policy is re-evaluated for every row scanned.
    // Wrapped in a sub-select, the planner runs it once as an InitPlan.
    const { rows } = await db.query<{ policy: string; qual: string; roles: string[] }>(
      `select tablename || '.' || policyname as policy,
              coalesce(qual, '') || ' ' || coalesce(with_check, '') as qual,
              roles::text[] as roles
         from pg_policies where schemaname = 'public'`,
    );

    expect(rows.length).toBeGreaterThan(0);
    for (const { policy, qual, roles } of rows) {
      const bare = qual.replace(/SELECT auth\.uid\(\) AS uid/gi, '').match(/auth\.uid\(\)/i);
      expect(bare, `${policy}: ${qual}`).toBeNull();
      // Scoped to signed-in users, so anon never even evaluates the predicate.
      expect(roles, policy).toEqual(['authenticated']);
    }
  });

  it('index every foreign key that a cascade or a lookup uses (Supabase lint 0001)', async () => {
    // A FK is only covered by a NON-partial index that leads with the FK column.
    // Unindexed, ON DELETE CASCADE scans the whole child table — and erasing a
    // prospect (§23) is exactly a cascading session delete.
    const { rows } = await db.query<{ fk: string }>(`
      select c.conrelid::regclass::text || '.' || a.attname as fk
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace
         and not exists (select 1 from pg_index i
                          where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]
                            and i.indpred is null)
       order by 1`);

    // sessions.card_id is deliberately served by the partial unique index alone:
    // every lookup is "the active session for this card", and cards are never
    // deleted (§24.4), so there is no cascade to scan for.
    expect(rows.map((r) => r.fk)).toEqual(['sessions.card_id']);
  });

  it('pin search_path on every function (Supabase lint 0011)', async () => {
    // A mutable search_path lets a caller shadow public objects with their own.
    const { rows } = await db.query<{ fn: string }>(
      `select p.proname as fn
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                           where c like 'search_path=%')`,
    );
    expect(rows.map((r) => r.fn)).toEqual([]);
  });
});

describe('colour_for_sequence', () => {
  it('agrees with lib/domain/colours.ts across several cycles', async () => {
    const sequences = Array.from({ length: 25 }, (_, i) => i + 1);
    const { rows } = await db.query<{ seq: number; colour: string }>(
      `select s as seq, public.colour_for_sequence(s) as colour
         from generate_series(1, 25) as s order by s`,
    );

    expect(rows).toHaveLength(sequences.length);
    for (const { seq, colour } of rows) {
      expect(colour, `sequence ${seq}`).toBe(colourForSequence(seq));
    }
  });

  it('repeats the palette every eight cards (§10.3)', async () => {
    const { rows } = await db.query<{ a: string; b: string }>(
      `select public.colour_for_sequence(1) as a, public.colour_for_sequence(9) as b`,
    );
    expect(rows[0]!.a).toBe(rows[0]!.b);
    expect(rows[0]!.a).toBe(COLOUR_PALETTE[0]);
  });
});

describe('register_card (§12.1)', () => {
  it('assigns a sequence number and colour, and marks the card assigned', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();

    const { rows } = await db.query<{
      id: string;
      event_sequence_number: number;
      colour_tag: string;
      prospect_name: string | null;
    }>(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      'Tom',
    ]);

    const session = rows[0]!;
    expect(session.id).toBe(sessionId);
    expect(session.event_sequence_number).toBe(1);
    expect(session.colour_tag).toBe('Red');
    expect(session.prospect_name).toBe('Tom');

    const card = await db.query<{ status: string }>(
      `select status from public.cards where code = $1`,
      [fx.codes[0]!],
    );
    expect(card.rows[0]!.status).toBe('assigned');

    const events = await db.query<{ type: string }>(
      `select type from public.session_events where session_id = $1`,
      [sessionId],
    );
    expect(events.rows.map((r) => r.type)).toEqual(['registered']);
  });

  it('is idempotent: the same device-generated id twice returns one session', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    const args = [sessionId, fx.codes[0]!, fx.eventId, fx.userId, 'Zaid', null];

    const first = await db.query<{ id: string; event_sequence_number: number }>(
      `select * from public.register_card($1, $2, $3, $4, $5, $6)`,
      args,
    );
    const second = await db.query<{ id: string; event_sequence_number: number }>(
      `select * from public.register_card($1, $2, $3, $4, $5, $6)`,
      args,
    );

    expect(second.rows[0]!.id).toBe(first.rows[0]!.id);
    // Critically, the replay must NOT burn a second sequence number.
    expect(second.rows[0]!.event_sequence_number).toBe(first.rows[0]!.event_sequence_number);

    const count = await db.query<{ n: number }>(
      `select count(*)::int as n from public.sessions where card_id =
         (select id from public.cards where code = $1)`,
      [fx.codes[0]!],
    );
    expect(count.rows[0]!.n).toBe(1);
  });

  it('refuses a card that is already assigned', async () => {
    const fx = await seedFixture(db);
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      crypto.randomUUID(),
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    await expect(
      db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
        crypto.randomUUID(), // a different device, the same card
        fx.codes[0]!,
        fx.eventId,
        fx.userId,
        'Zaid',
        null,
      ]),
    ).rejects.toThrow(/card_already_assigned/);
  });

  it('refuses an unknown code and an unknown event', async () => {
    const fx = await seedFixture(db);

    await expect(
      db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
        crypto.randomUUID(),
        'ZZZZZZZZ',
        fx.eventId,
        fx.userId,
        'Zaid',
        null,
      ]),
    ).rejects.toThrow(/card_not_found/);

    await expect(
      db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
        crypto.randomUUID(),
        fx.codes[1]!,
        crypto.randomUUID(),
        fx.userId,
        'Zaid',
        null,
      ]),
    ).rejects.toThrow(/event_not_found/);
  });

  it('will not let one rep register another rep’s card', async () => {
    const mine = await seedFixture(db);
    const theirs = await seedFixture(db);

    await expect(
      db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
        crypto.randomUUID(),
        theirs.codes[0]!,
        mine.eventId,
        mine.userId,
        'Zaid',
        null,
      ]),
    ).rejects.toThrow(/card_not_found/);
  });

  it('numbers cards per event, starting at 1 each time (§10.3)', async () => {
    const fx = await seedFixture(db, { cards: 3 });
    const otherEvent = await db.query<{ id: string }>(
      `insert into public.events(user_id, name) values ($1, $2) returning id`,
      [fx.userId, 'Maritime Compliance Summit'],
    );

    const first = await db.query<{ event_sequence_number: number; colour_tag: string }>(
      `select * from public.register_card($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), fx.codes[0]!, fx.eventId, fx.userId, 'Zaid', null],
    );
    const second = await db.query<{ event_sequence_number: number; colour_tag: string }>(
      `select * from public.register_card($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), fx.codes[1]!, fx.eventId, fx.userId, 'Zaid', null],
    );
    const otherEventFirst = await db.query<{ event_sequence_number: number }>(
      `select * from public.register_card($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), fx.codes[2]!, otherEvent.rows[0]!.id, fx.userId, 'Zaid', null],
    );

    expect(first.rows[0]!.event_sequence_number).toBe(1);
    expect(first.rows[0]!.colour_tag).toBe('Red');
    expect(second.rows[0]!.event_sequence_number).toBe(2);
    expect(second.rows[0]!.colour_tag).toBe('Blue');
    // The counter is per event, so the second event starts at 1 again.
    expect(otherEventFirst.rows[0]!.event_sequence_number).toBe(1);
  });
});

describe('the data-leak guard (§11.3)', () => {
  it('rejects a second ACTIVE session for one card, at the database level', async () => {
    const fx = await seedFixture(db);
    const first = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      first,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    const cardId = (
      await db.query<{ id: string }>(`select id from public.cards where code = $1`, [fx.codes[0]!])
    ).rows[0]!.id;

    // Bypass register_card entirely — this is the "direct attempt" the spec names.
    // Without sessions_one_active_per_card, an old prospect tapping a month later
    // would be shown a newer prospect's name, company and personal notes.
    await expect(
      db.query(
        `insert into public.sessions
           (id, user_id, card_id, event_id, event_sequence_number, colour_tag, registered_by)
         values ($1, $2, $3, $4, 99, 'Teal', 'Someone')`,
        [crypto.randomUUID(), fx.userId, cardId, fx.eventId],
      ),
    ).rejects.toThrow(/sessions_one_active_per_card|duplicate key/);
  });

  it('allows a replacement session once the first is voided (§10.1)', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    await db.query(`select * from public.void_session($1, $2)`, [sessionId, fx.userId]);

    const card = await db.query<{ status: string }>(
      `select status from public.cards where code = $1`,
      [fx.codes[0]!],
    );
    // The card is voided too, because it may already be in someone's pocket.
    expect(card.rows[0]!.status).toBe('voided');

    const cardId = (
      await db.query<{ id: string }>(`select id from public.cards where code = $1`, [fx.codes[0]!])
    ).rows[0]!.id;

    // The partial index only covers active rows, so the audit trail can hold both.
    await expect(
      db.query(
        `insert into public.sessions
           (id, user_id, card_id, event_id, event_sequence_number, colour_tag, registered_by)
         values ($1, $2, $3, $4, 2, 'Blue', 'Zaid')`,
        [crypto.randomUUID(), fx.userId, cardId, fx.eventId],
      ),
    ).resolves.toBeDefined();
  });
});

describe('save_session_details (§13)', () => {
  it('writes details and enqueues the job in one transaction', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    const { rows } = await db.query<{
      prospect_name: string;
      problems: string[];
      enrichment_status: string;
      details_completed_at: string | null;
    }>(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
      sessionId,
      fx.userId,
      JSON.stringify({
        prospect_name: 'Tom',
        prospect_company: 'BuildRite',
        problems: ['Idle machine tracking'],
        memorable_info: 'Arsenal fan, two kids',
        prospect_phone: '',
      }),
    ]);

    const session = rows[0]!;
    expect(session.prospect_name).toBe('Tom');
    expect(session.problems).toEqual(['Idle machine tracking']);
    expect(session.enrichment_status).toBe('queued');
    expect(session.details_completed_at).not.toBeNull();

    const jobs = await db.query<{ n: number }>(
      `select count(*)::int as n from public.jobs where session_id = $1 and status = 'queued'`,
      [sessionId],
    );
    expect(jobs.rows[0]!.n).toBe(1);
  });

  it('never creates a second live job for one session (§11.4)', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    const details = JSON.stringify({ prospect_name: 'Tom', problems: ['Idle machine tracking'] });
    // A rep editing the same session three times. Both the after() kick and the
    // cron sweep can reach the same row; a double-enqueue must be impossible.
    for (let i = 0; i < 3; i++) {
      await db.query(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
        sessionId,
        fx.userId,
        details,
      ]);
    }

    const jobs = await db.query<{ n: number }>(
      `select count(*)::int as n from public.jobs where session_id = $1`,
      [sessionId],
    );
    expect(jobs.rows[0]!.n).toBe(1);
  });

  it('refuses to write details for another rep’s session', async () => {
    const mine = await seedFixture(db);
    const theirs = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      mine.codes[0]!,
      mine.eventId,
      mine.userId,
      'Zaid',
      null,
    ]);

    await expect(
      db.query(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
        sessionId,
        theirs.userId,
        JSON.stringify({ prospect_name: 'Snooping' }),
      ]),
    ).rejects.toThrow(/session_not_found/);
  });
});

describe('record_prospect_view (§10.4)', () => {
  it('records which sticker opened the card, on the first view only', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    await db.query(`select public.record_prospect_view($1, $2)`, [sessionId, 'qr']);
    // A later NFC tap does not overwrite how the card was first opened.
    await db.query(`select public.record_prospect_view($1, $2)`, [sessionId, 'nfc']);

    const { rows } = await db.query<{ first_view_source: string }>(
      `select first_view_source from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.first_view_source).toBe('qr');

    const events = await db.query<{ meta: { source: string } }>(
      `select meta from public.session_events where session_id = $1 and type = 'prospect_viewed'`,
      [sessionId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.meta.source).toBe('qr');
  });

  it('treats a missing or unknown source as nfc', async () => {
    const fx = await seedFixture(db);
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [id, code] of [
      [a, fx.codes[0]!],
      [b, fx.codes[1]!],
    ] as const) {
      await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
        id,
        code,
        fx.eventId,
        fx.userId,
        'Zaid',
        null,
      ]);
    }

    await db.query(`select public.record_prospect_view($1)`, [a]);
    await db.query(`select public.record_prospect_view($1, $2)`, [b, "qr'; drop table x;--"]);

    const { rows } = await db.query<{ id: string; first_view_source: string }>(
      `select id, first_view_source from public.sessions where id = any($1)`,
      [[a, b]],
    );
    expect(rows.map((r) => r.first_view_source)).toEqual(['nfc', 'nfc']);
  });

  it('sets first_viewed_at once and counts every subsequent view', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    const first = await db.query<{ record_prospect_view: boolean }>(
      `select public.record_prospect_view($1)`,
      [sessionId],
    );
    expect(first.rows[0]!.record_prospect_view).toBe(true);

    const second = await db.query<{ record_prospect_view: boolean }>(
      `select public.record_prospect_view($1)`,
      [sessionId],
    );
    expect(second.rows[0]!.record_prospect_view).toBe(false);

    const { rows } = await db.query<{ view_count: number; first_viewed_at: string }>(
      `select view_count, first_viewed_at from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.view_count).toBe(2);
    expect(rows[0]!.first_viewed_at).not.toBeNull();

    // The audit trail records the first view once, not twice.
    const events = await db.query<{ n: number }>(
      `select count(*)::int as n from public.session_events
        where session_id = $1 and type = 'prospect_viewed'`,
      [sessionId],
    );
    expect(events.rows[0]!.n).toBe(1);
  });
});

describe('the chat cap (§18.1)', () => {
  async function session() {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);
    return sessionId;
  }

  const claim = async (sessionId: string) =>
    (
      await db.query<{ n: number | null }>(`select public.claim_chat_response($1) as n`, [
        sessionId,
      ])
    ).rows[0]!.n;

  it('grants five responses and refuses the sixth, even fired at once', async () => {
    const sessionId = await session();
    const results = await Promise.all(Array.from({ length: 6 }, () => claim(sessionId)));

    expect(results.filter((n) => n !== null)).toHaveLength(5);
    expect(results.filter((n) => n === null)).toHaveLength(1);
  });

  it('hands a claim back when the model call failed', async () => {
    const sessionId = await session();
    for (let i = 0; i < 5; i++) await claim(sessionId);
    expect(await claim(sessionId)).toBeNull();

    await db.query(`select public.release_chat_response($1)`, [sessionId]);
    expect(await claim(sessionId)).toBe(5);
  });

  it('never releases below zero', async () => {
    const sessionId = await session();
    await db.query(`select public.release_chat_response($1)`, [sessionId]);
    expect(await claim(sessionId)).toBe(1);
  });

  it('refuses a voided session', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);
    await db.query(`select * from public.void_session($1, $2)`, [sessionId, fx.userId]);
    expect(await claim(sessionId)).toBeNull();
  });

  it('records the question and the answer together', async () => {
    const sessionId = await session();
    await db.query(`select public.record_chat_turn($1, $2, $3)`, [
      sessionId,
      'Does it work with our telematics?',
      'That one is for Zaid.',
    ]);
    const { rows } = await db.query<{ role: string; content: string }>(
      `select role, content from public.chat_messages where session_id = $1 order by id`,
      [sessionId],
    );
    expect(rows).toEqual([
      { role: 'user', content: 'Does it work with our telematics?' },
      { role: 'assistant', content: 'That one is for Zaid.' },
    ]);
  });
});

describe('record_booking (§19.1)', () => {
  async function session() {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);
    return sessionId;
  }

  const book = async (
    uid: string,
    status: string,
    sessionId: string | null,
    rescheduledFrom: string | null = null,
  ) =>
    (
      await db.query<{ r: string }>(
        `select public.record_booking($1, $2, $3, $4, $5, $6, $7) as r`,
        [uid, status, sessionId, '2026-09-24T10:00:00Z', 'tom@example.com', 'Tom', rescheduledFrom],
      )
    ).rows[0]!.r;

  const events = async (sessionId: string) =>
    (
      await db.query<{ type: string }>(
        `select type from public.session_events
          where session_id = $1 and type like 'booking_%' order by id`,
        [sessionId],
      )
    ).rows.map((r) => r.type);

  it('does not duplicate a replayed delivery', async () => {
    const sessionId = await session();
    const uid = `bk_${crypto.randomUUID()}`;

    expect(await book(uid, 'confirmed', sessionId)).toBe('created');
    expect(await book(uid, 'confirmed', sessionId)).toBe('unchanged');

    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.bookings where provider_event_id = $1`,
      [uid],
    );
    expect(rows[0]!.n).toBe(1);
    expect(await events(sessionId)).toEqual(['booking_created']);
  });

  it('holds the transaction-scoped bookings lock', async () => {
    const sessionId = await session();
    const uid = `bk_${crypto.randomUUID()}`;
    await db.transaction(async (tx) => {
      await tx.query(`select public.record_booking($1, 'confirmed', $2, null, null, null, null)`, [
        uid,
        sessionId,
      ]);
      const { rows } = await tx.query(
        `select granted from pg_locks
          where locktype = 'advisory' and pid = pg_backend_pid() and objsubid = 1
            and (classid::bigint << 32 | objid::bigint) = hashtextextended('bookings', 0)`,
      );
      expect(rows).toEqual([{ granted: true }]);
    });
  });

  it('updates status on a cancellation rather than deleting', async () => {
    const sessionId = await session();
    const uid = `bk_${crypto.randomUUID()}`;
    await book(uid, 'confirmed', sessionId);
    expect(await book(uid, 'cancelled', null)).toBe('updated');

    const { rows } = await db.query<{ status: string; session_id: string }>(
      `select status, session_id from public.bookings where provider_event_id = $1`,
      [uid],
    );
    // The link survives a delivery that did not carry the metadata.
    expect(rows[0]).toEqual({ status: 'cancelled', session_id: sessionId });
    expect(await events(sessionId)).toEqual(['booking_created', 'booking_cancelled']);
  });

  it('marks the original booking rescheduled', async () => {
    const sessionId = await session();
    const first = `bk_${crypto.randomUUID()}`;
    const second = `bk_${crypto.randomUUID()}`;
    await book(first, 'confirmed', sessionId);
    await book(second, 'confirmed', sessionId, first);

    const { rows } = await db.query<{ provider_event_id: string; status: string }>(
      `select provider_event_id, status from public.bookings
        where provider_event_id = any($1) order by created_at, provider_event_id`,
      [[first, second]],
    );
    expect(Object.fromEntries(rows.map((r) => [r.provider_event_id, r.status]))).toEqual({
      [first]: 'rescheduled',
      [second]: 'confirmed',
    });
  });

  it('keeps a booking for a deleted session without its attendee details', async () => {
    const sessionId = await session();
    const uid = `bk_${crypto.randomUUID()}`;
    expect(await book(uid, 'confirmed', sessionId)).toBe('created');
    await db.query(`select public.delete_session(id, user_id) from public.sessions where id = $1`, [
      sessionId,
    ]);

    const booking = async () =>
      (
        await db.query(
          `select session_id, prospect_email, prospect_name, status
             from public.bookings where provider_event_id = $1`,
          [uid],
        )
      ).rows;

    expect(await book(uid, 'confirmed', sessionId)).toBe('created');
    expect(await booking()).toEqual([
      { session_id: null, prospect_email: null, prospect_name: null, status: 'confirmed' },
    ]);

    // An earlier delivery without session metadata may have added attendee details.
    expect(await book(uid, 'confirmed', null)).toBe('unchanged');
    expect(await book(uid, 'cancelled', sessionId)).toBe('updated');
    expect(await booking()).toEqual([
      { session_id: null, prospect_email: null, prospect_name: null, status: 'cancelled' },
    ]);
  });
});

describe('the tap alert (Phase 5)', () => {
  it('queues exactly one notify_tap job, on the first real view only', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    for (let i = 0; i < 3; i++) {
      await db.query(`select public.record_prospect_view($1)`, [sessionId]);
    }

    const { rows } = await db.query<{ n: number; user_id: string }>(
      `select count(*)::int as n, min(user_id::text) as user_id from public.jobs
        where session_id = $1 and type = 'notify_tap'`,
      [sessionId],
    );
    expect(rows[0]!.n).toBe(1);
    expect(rows[0]!.user_id).toBe(fx.userId);
  });

  it('queues nothing for a session that does not exist', async () => {
    const missing = crypto.randomUUID();
    const { rows } = await db.query<{ record_prospect_view: boolean }>(
      `select public.record_prospect_view($1)`,
      [missing],
    );
    expect(rows[0]!.record_prospect_view).toBe(false);
  });
});

describe('complete_enrichment (§12.3)', () => {
  it('is a no-op on replay', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);

    const args = [sessionId, JSON.stringify({ signals: [] }), 'A specific pitch.', 'model-a'];
    await db.query(`select public.complete_enrichment($1, $2::jsonb, $3, $4)`, args);
    await db.query(`select public.complete_enrichment($1, $2::jsonb, $3, $4)`, [
      sessionId,
      JSON.stringify({ signals: ['different'] }),
      'A DIFFERENT pitch that must not overwrite the first.',
      'model-b',
    ]);

    const { rows } = await db.query<{ generated_pitch: string; generated_pitch_model: string }>(
      `select generated_pitch, generated_pitch_model from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.generated_pitch).toBe('A specific pitch.');
    expect(rows[0]!.generated_pitch_model).toBe('model-a');

    const events = await db.query<{ n: number }>(
      `select count(*)::int as n from public.session_events
        where session_id = $1 and type = 'enrichment_completed'`,
      [sessionId],
    );
    expect(events.rows[0]!.n).toBe(1);
  });
});

describe('approve_pitch (review before it goes live)', () => {
  it('approves only a finished run the rep saw, records it, and can withdraw it', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);
    const revision = async () =>
      (
        await db.query<{ details_revision: number }>(
          `select details_revision from public.sessions where id = $1`,
          [sessionId],
        )
      ).rows[0]!.details_revision;

    // Nothing finished yet: approval is refused even with the right revision.
    // (Each approval below also names the finished status the rep saw.)
    await expect(
      db.query(`select * from public.approve_pitch($1, $2, true, $3, 'completed')`, [
        sessionId,
        fx.userId,
        await revision(),
      ]),
    ).rejects.toThrow(/pitch_changed/);

    await db.query(`select public.complete_enrichment($1, $2::jsonb, $3, $4, null, $5)`, [
      sessionId,
      JSON.stringify({ facts: [] }),
      'A pitch.',
      'model-a',
      'pitch-v1',
    ]);

    await expect(
      db.query(`select * from public.approve_pitch($1, $2, true, $3, 'completed')`, [
        sessionId,
        crypto.randomUUID(),
        await revision(),
      ]),
    ).rejects.toThrow(/session_not_found/);
    await expect(
      db.query(`select * from public.approve_pitch($1, $2, true, $3, 'completed')`, [
        sessionId,
        fx.userId,
        (await revision()) - 1,
      ]),
    ).rejects.toThrow(/pitch_changed/);

    // Approving what was shown while it was still being written is refused.
    await expect(
      db.query(`select * from public.approve_pitch($1, $2, true, $3, 'failed')`, [
        sessionId,
        fx.userId,
        await revision(),
      ]),
    ).rejects.toThrow(/pitch_changed/);

    await db.query(`select * from public.approve_pitch($1, $2, true, $3, 'completed')`, [
      sessionId,
      fx.userId,
      await revision(),
    ]);
    let { rows } = await db.query<{ pitch_approved_revision: number | null }>(
      `select pitch_approved_revision from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.pitch_approved_revision).toBe(await revision());

    await db.query(`select * from public.approve_pitch($1, $2, false)`, [sessionId, fx.userId]);
    ({ rows } = await db.query<{ pitch_approved_revision: number | null }>(
      `select pitch_approved_revision from public.sessions where id = $1`,
      [sessionId],
    ));
    expect(rows[0]!.pitch_approved_revision).toBeNull();

    const events = await db.query<{ type: string }>(
      `select type from public.session_events where session_id = $1 and type like 'pitch_%' order by id`,
      [sessionId],
    );
    expect(events.rows.map((r) => r.type)).toEqual(['pitch_approved', 'pitch_unapproved']);
  });
});

describe('enable_review_before_live', () => {
  it('keeps a live pitch live: review off, rev 2 published, review on', async () => {
    const fx = await seedFixture(db);
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, $6)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
      null,
    ]);
    await db.query(`select public.complete_enrichment($1, $2::jsonb, $3, $4, null, $5)`, [
      sessionId,
      JSON.stringify({ facts: [] }),
      'A pitch.',
      'model-a',
      'pitch-v1',
    ]);
    const rev1 = (
      await db.query<{ details_revision: number }>(
        `select details_revision from public.sessions where id = $1`,
        [sessionId],
      )
    ).rows[0]!.details_revision;
    await db.query(`select * from public.approve_pitch($1, $2, true, $3, 'completed')`, [
      sessionId,
      fx.userId,
      rev1,
    ]);
    // Review is off: revision 2 goes live without anyone approving it.
    await db.query(`update public.profiles set review_before_live = false where id = $1`, [
      fx.userId,
    ]);
    await db.query(
      `update public.sessions set details_revision = details_revision + 1 where id = $1`,
      [sessionId],
    );

    const { rows: count } = await db.query<{ n: number }>(
      `select public.enable_review_before_live($1) as n`,
      [fx.userId],
    );
    expect(count[0]!.n).toBe(1);

    const { rows } = await db.query<{
      details_revision: number;
      pitch_approved_revision: number | null;
      on: boolean;
    }>(
      `select s.details_revision, s.pitch_approved_revision, p.review_before_live as on
         from public.sessions s join public.profiles p on p.id = s.user_id where s.id = $1`,
      [sessionId],
    );
    expect(rows[0]!.pitch_approved_revision).toBe(rows[0]!.details_revision);
    expect(rows[0]!.details_revision).toBe(rev1 + 1);
    expect(rows[0]!.on).toBe(true);
  });
});

describe('the rep sees the pitch first (§14.5)', () => {
  async function registered() {
    const fx = await seedFixture(db);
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

  const commit = (sessionId: string, pitch: string, model = 'model-a', prompt = 'pitch-v1') =>
    db.query(`select public.complete_enrichment($1, $2::jsonb, $3, $4, null, $5)`, [
      sessionId,
      JSON.stringify({ facts: [] }),
      pitch,
      model,
      prompt,
    ]);

  it('records the prompt version alongside the model', async () => {
    const { sessionId } = await registered();
    await commit(sessionId, 'A pitch.', 'model-a', 'pitch-v7');

    const { rows } = await db.query<{ generated_pitch_prompt: string }>(
      `select generated_pitch_prompt from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.generated_pitch_prompt).toBe('pitch-v7');
  });

  it('keeps the rep’s edit apart from the generated pitch, and resets it', async () => {
    const { sessionId, userId } = await registered();
    await commit(sessionId, 'What the model wrote.');

    await db.query(`select * from public.set_rep_pitch($1, $2, $3)`, [
      sessionId,
      userId,
      '  What Zaid wrote.  ',
    ]);
    let { rows } = await db.query<{ generated_pitch: string; rep_pitch: string | null }>(
      `select generated_pitch, rep_pitch from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.rep_pitch).toBe('What Zaid wrote.');
    expect(rows[0]!.generated_pitch).toBe('What the model wrote.');

    await db.query(`select * from public.set_rep_pitch($1, $2, null)`, [sessionId, userId]);
    ({ rows } = await db.query<{ generated_pitch: string; rep_pitch: string | null }>(
      `select generated_pitch, rep_pitch from public.sessions where id = $1`,
      [sessionId],
    ));
    expect(rows[0]!.rep_pitch).toBeNull();

    const events = await db.query<{ type: string }>(
      `select type from public.session_events
        where session_id = $1 and type like 'pitch_%' order by id`,
      [sessionId],
    );
    expect(events.rows.map((r) => r.type)).toEqual(['pitch_edited', 'pitch_reset']);
  });

  it('never lets a re-enrich overwrite the rep’s edit', async () => {
    const { sessionId, userId } = await registered();
    await db.query(`select * from public.set_rep_pitch($1, $2, $3)`, [
      sessionId,
      userId,
      'What Zaid wrote.',
    ]);
    await db.query(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
      sessionId,
      userId,
      JSON.stringify({ prospect_name: 'Tom', problems: ['Idle machine tracking'] }),
    ]);
    await commit(sessionId, 'A fresh model pitch.');

    const { rows } = await db.query<{ generated_pitch: string; rep_pitch: string }>(
      `select generated_pitch, rep_pitch from public.sessions where id = $1`,
      [sessionId],
    );
    expect(rows[0]!.generated_pitch).toBe('A fresh model pitch.');
    expect(rows[0]!.rep_pitch).toBe('What Zaid wrote.');
  });

  it('refuses to edit or rate another rep’s session', async () => {
    const mine = await registered();
    const theirs = await seedFixture(db);
    await commit(mine.sessionId, 'A pitch.');

    await expect(
      db.query(`select * from public.set_rep_pitch($1, $2, $3)`, [
        mine.sessionId,
        theirs.userId,
        'Hijacked.',
      ]),
    ).rejects.toThrow(/session_not_found/);
    await expect(
      db.query(`select * from public.rate_pitch($1, $2, 1::smallint, null)`, [
        mine.sessionId,
        theirs.userId,
      ]),
    ).rejects.toThrow(/session_not_found/);
  });

  it('rates the model’s pitch, keeps one judgement per pitch, and keeps old ones', async () => {
    const { sessionId, userId } = await registered();

    await expect(
      db.query(`select * from public.rate_pitch($1, $2, 1::smallint, null)`, [sessionId, userId]),
    ).rejects.toThrow(/nothing_to_rate/);

    await commit(sessionId, 'First pitch.', 'model-a', 'pitch-v1');
    await db.query(`select * from public.rate_pitch($1, $2, 1::smallint, null)`, [
      sessionId,
      userId,
    ]);
    // Changing your mind about the same pitch replaces the judgement.
    await db.query(`select * from public.rate_pitch($1, $2, (-1)::smallint, $3)`, [
      sessionId,
      userId,
      'Too generic',
    ]);

    // A re-enrich writes a new pitch; the old judgement survives with its text.
    await db.query(`update public.sessions set enrichment_status = 'queued' where id = $1`, [
      sessionId,
    ]);
    await commit(sessionId, 'Second pitch.', 'model-b', 'pitch-v2');
    await db.query(`select * from public.rate_pitch($1, $2, 1::smallint, null)`, [
      sessionId,
      userId,
    ]);

    const { rows } = await db.query<{
      pitch: string;
      model: string;
      prompt: string;
      rating: number;
      reason: string | null;
    }>(
      `select pitch, model, prompt, rating, reason from public.pitch_ratings
        where session_id = $1 order by id`,
      [sessionId],
    );
    expect(rows).toEqual([
      {
        pitch: 'First pitch.',
        model: 'model-a',
        prompt: 'pitch-v1',
        rating: -1,
        reason: 'Too generic',
      },
      { pitch: 'Second pitch.', model: 'model-b', prompt: 'pitch-v2', rating: 1, reason: null },
    ]);
  });

  it('rejects a rating that is not thumbs up or down', async () => {
    const { sessionId, userId } = await registered();
    await commit(sessionId, 'A pitch.');
    await expect(
      db.query(`select * from public.rate_pitch($1, $2, 5::smallint, null)`, [sessionId, userId]),
    ).rejects.toThrow();
  });
});

describe('queue_event_digests (morning-after email)', () => {
  async function eventWithCard(eventDate: string) {
    const fx = await seedFixture(db, { cards: 1 });
    await db.query(`update public.events set event_date = $1 where id = $2`, [
      eventDate,
      fx.eventId,
    ]);
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, null)`, [
      crypto.randomUUID(),
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
    ]);
    return fx;
  }

  async function digestJobs(eventId: string) {
    const { rows } = await db.query<{ round: number }>(
      `select (payload->>'round')::int as round from public.jobs
        where type = 'event_digest' and payload->>'event_id' = $1 order by 1`,
      [eventId],
    );
    return rows.map((r) => r.round);
  }

  it('queues round 1 at 08:00 London the morning after, exactly once', async () => {
    const fx = await eventWithCard('2026-10-05');

    await db.query(`select public.queue_event_digests($1)`, ['2026-10-06T06:59:00Z']);
    expect(await digestJobs(fx.eventId)).toEqual([]); // 07:59 BST — not yet

    await db.query(`select public.queue_event_digests($1)`, ['2026-10-06T07:00:00Z']);
    await db.query(`select public.queue_event_digests($1)`, ['2026-10-06T07:01:00Z']);
    expect(await digestJobs(fx.eventId)).toEqual([1]);

    await db.query(`select public.queue_event_digests($1)`, ['2026-10-07T07:00:00Z']);
    expect(await digestJobs(fx.eventId)).toEqual([1, 2]);
  });

  it('uses the first registration as the day for an event with no date', async () => {
    const fx = await eventWithCard('2026-10-05');
    await db.query(`update public.events set event_date = null where id = $1`, [fx.eventId]);
    const { rows } = await db.query<{ due: string }>(
      `select (((now() at time zone 'Europe/London')::date + 1 + time '08:00')
                at time zone 'Europe/London') as due`,
    );
    await db.query(`select public.queue_event_digests($1)`, [rows[0]!.due]);
    expect(await digestJobs(fx.eventId)).toEqual([1]);
  });

  it('skips an undated event whose first registration is long past', async () => {
    const fx = await eventWithCard('2026-10-05');
    await db.query(`update public.events set event_date = null where id = $1`, [fx.eventId]);
    await db.query(
      `update public.sessions set registered_at = now() - interval '30 days' where event_id = $1`,
      [fx.eventId],
    );
    await db.query(`select public.queue_event_digests(now())`);
    expect(await digestJobs(fx.eventId)).toEqual([]);
  });

  it('never mails about an event that is long past', async () => {
    const fx = await eventWithCard('2026-01-10');
    await db.query(`select public.queue_event_digests($1)`, ['2026-10-06T07:00:00Z']);
    expect(await digestJobs(fx.eventId)).toEqual([]);
  });
});

describe('release_card (pre-activated, never handed out)', () => {
  async function registered() {
    const fx = await seedFixture(db, { cards: 1 });
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, null)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
    ]);
    return { ...fx, sessionId };
  }

  it('keeps a partially captured lead active even before details are complete', async () => {
    const fx = await registered();
    await db.query("update public.sessions set prospect_name='Sam' where id=$1", [fx.sessionId]);
    await expect(
      db.query('select public.release_card($1,$2)', [fx.sessionId, fx.userId]),
    ).rejects.toThrow(/card_not_releasable/);
    expect(
      (await db.query('select status from public.sessions where id=$1', [fx.sessionId])).rows[0],
    ).toMatchObject({ status: 'active' });
  });
  it('rolls back release when the card is no longer assigned', async () => {
    const fx = await registered();
    await db.query("update public.cards set status='voided' where code=$1", [fx.codes[0]!]);
    await expect(
      db.query('select public.release_card($1,$2)', [fx.sessionId, fx.userId]),
    ).rejects.toThrow(/card_not_releasable/);
    expect(
      (await db.query('select status from public.sessions where id=$1', [fx.sessionId])).rows[0],
    ).toMatchObject({ status: 'active' });
  });

  it('puts an untouched card back so it can be registered again', async () => {
    const fx = await registered();
    await db.query(`select * from public.release_card($1, $2)`, [fx.sessionId, fx.userId]);

    const card = await db.query<{ status: string }>(
      `select status from public.cards where code = $1`,
      [fx.codes[0]!],
    );
    expect(card.rows[0]!.status).toBe('available');

    // A second registration now succeeds, and the old session stays as audit.
    const again = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, null)`, [
      again,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
    ]);
    const { rows } = await db.query<{ status: string }>(
      `select status from public.sessions where card_id = (select id from public.cards where code = $1) order by registered_at`,
      [fx.codes[0]!],
    );
    expect(rows.map((r) => r.status)).toEqual(['voided', 'active']);
  });

  it('refuses once a prospect has opened the card', async () => {
    const fx = await registered();
    await db.query(`select public.record_prospect_view($1)`, [fx.sessionId]);
    await expect(
      db.query(`select * from public.release_card($1, $2)`, [fx.sessionId, fx.userId]),
    ).rejects.toThrow(/card_not_releasable/);
  });

  it('refuses once details were added — the card was handed to someone', async () => {
    const fx = await registered();
    await db.query(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
      fx.sessionId,
      fx.userId,
      JSON.stringify({ prospect_name: 'Tom', problems: ['Idle machine tracking'] }),
    ]);
    await expect(
      db.query(`select * from public.release_card($1, $2)`, [fx.sessionId, fx.userId]),
    ).rejects.toThrow(/card_not_releasable/);
  });

  it("refuses another rep's session", async () => {
    const fx = await registered();
    await expect(
      db.query(`select * from public.release_card($1, $2)`, [fx.sessionId, crypto.randomUUID()]),
    ).rejects.toThrow(/card_not_releasable/);
  });
});

describe('Phase 7: no-tap follow-up, deletion, retention', () => {
  async function detailed(registeredAt: string) {
    const fx = await seedFixture(db, { cards: 1 });
    const sessionId = crypto.randomUUID();
    await db.query(`select * from public.register_card($1, $2, $3, $4, $5, null)`, [
      sessionId,
      fx.codes[0]!,
      fx.eventId,
      fx.userId,
      'Zaid',
    ]);
    await db.query(`select * from public.save_session_details($1, $2, $3::jsonb)`, [
      sessionId,
      fx.userId,
      JSON.stringify({
        prospect_name: 'Tom',
        linkedin_url: 'https://www.linkedin.com/in/tom',
        problems: ['Idle machine tracking'],
      }),
    ]);
    // The enrich job from the save would block nothing here, but keep the queue clean.
    await db.query(`delete from public.jobs where session_id = $1`, [sessionId]);
    await db.query(`update public.sessions set registered_at = $1 where id = $2`, [
      registeredAt,
      sessionId,
    ]);
    return { ...fx, sessionId };
  }

  const followupJobs = async (sessionId: string) =>
    (
      await db.query(`select id from public.jobs where session_id = $1 and type = 'followup'`, [
        sessionId,
      ])
    ).rows.length;

  it('queues one follow-up per unopened session after 24 hours, however often it runs', async () => {
    const fx = await detailed('2026-10-05T18:00:00Z');

    await db.query(`select public.queue_no_tap_followups($1)`, ['2026-10-06T10:00:00Z']);
    expect(await followupJobs(fx.sessionId)).toBe(0); // only 16 hours

    await db.query(`select public.queue_no_tap_followups($1)`, ['2026-10-06T19:00:00Z']);
    await db.query(`select public.queue_no_tap_followups($1)`, ['2026-10-06T19:01:00Z']);
    expect(await followupJobs(fx.sessionId)).toBe(1);

    // The job's commit: one draft, however often it is saved.
    await db.query(`select public.save_followup_draft($1, 'linkedin', 'a')`, [fx.sessionId]);
    await db.query(`select public.save_followup_draft($1, 'linkedin', 'b')`, [fx.sessionId]);
    const drafts = await db.query<{ draft_text: string }>(
      `select draft_text from public.followup_drafts where session_id = $1`,
      [fx.sessionId],
    );
    expect(drafts.rows.map((r) => r.draft_text)).toEqual(['a']);

    // Once a draft exists, nothing more is queued.
    await db.query(`update public.jobs set status = 'succeeded' where session_id = $1`, [
      fx.sessionId,
    ]);
    await db.query(`select public.queue_no_tap_followups($1)`, ['2026-10-07T19:00:00Z']);
    expect(await followupJobs(fx.sessionId)).toBe(1);
  });

  it('never queues a follow-up for a card that was opened', async () => {
    const fx = await detailed('2026-10-05T18:00:00Z');
    await db.query(`select public.record_prospect_view($1)`, [fx.sessionId]);
    await db.query(`delete from public.jobs where session_id = $1`, [fx.sessionId]);
    await db.query(`select public.queue_no_tap_followups($1)`, ['2026-10-06T19:00:00Z']);
    expect(await followupJobs(fx.sessionId)).toBe(0);
  });

  it('marks a draft sent only for its own rep', async () => {
    const fx = await detailed('2026-10-05T18:00:00Z');
    await db.query(`select public.save_followup_draft($1, 'linkedin', 'x')`, [fx.sessionId]);
    const other = await db.query<{ mark_followup_sent: boolean }>(
      `select public.mark_followup_sent($1, $2)`,
      [fx.sessionId, crypto.randomUUID()],
    );
    expect(other.rows[0]!.mark_followup_sent).toBe(false);
    const own = await db.query<{ mark_followup_sent: boolean }>(
      `select public.mark_followup_sent($1, $2)`,
      [fx.sessionId, fx.userId],
    );
    expect(own.rows[0]!.mark_followup_sent).toBe(true);
  });

  it('deletes a session with its messages, events, drafts and bookings, and voids the card', async () => {
    const fx = await detailed('2026-10-05T18:00:00Z');
    await db.query(
      `insert into public.chat_messages(session_id, role, content) values ($1, 'user', 'hi')`,
      [fx.sessionId],
    );
    await db.query(`select public.save_followup_draft($1, 'linkedin', 'x')`, [fx.sessionId]);
    await db.query(
      `insert into public.bookings(session_id, provider_event_id, prospect_email) values ($1, 'b1', 'tom@x.com')`,
      [fx.sessionId],
    );

    const wrong = await db.query<{ delete_session: boolean }>(
      `select public.delete_session($1, $2)`,
      [fx.sessionId, crypto.randomUUID()],
    );
    expect(wrong.rows[0]!.delete_session).toBe(false);

    await db.query(`select public.delete_session($1, $2)`, [fx.sessionId, fx.userId]);

    for (const table of [
      'sessions',
      'chat_messages',
      'session_events',
      'followup_drafts',
      'bookings',
    ]) {
      const column = table === 'sessions' ? 'id' : 'session_id';
      const { rows } = await db.query(`select 1 from public.${table} where ${column} = $1`, [
        fx.sessionId,
      ]);
      expect(rows, table).toHaveLength(0);
    }
    const booking = await db.query(`select 1 from public.bookings where provider_event_id = 'b1'`);
    expect(booking.rows).toHaveLength(0);
    const card = await db.query<{ status: string }>(
      `select status from public.cards where code = $1`,
      [fx.codes[0]!],
    );
    expect(card.rows[0]!.status).toBe('voided');
  });

  it('purges sessions with no activity for the retention period, and only those', async () => {
    const old = await detailed('2025-01-01T00:00:00Z');
    const recent = await detailed('2026-09-01T00:00:00Z');
    // The updated_at trigger stamps now() on every write, so it is paused to backdate.
    await db.exec(`alter table public.sessions disable trigger sessions_set_updated_at`);
    await db.query(`update public.sessions set updated_at = registered_at where id = any($1)`, [
      [old.sessionId, recent.sessionId],
    ]);
    await db.exec(`alter table public.sessions enable trigger sessions_set_updated_at`);

    const { rows } = await db.query<{ purge_expired_sessions: number }>(
      `select public.purge_expired_sessions(12, $1)`,
      ['2026-10-01T00:00:00Z'],
    );
    expect(rows[0]!.purge_expired_sessions).toBeGreaterThanOrEqual(1);

    const left = await db.query<{ id: string }>(
      `select id from public.sessions where id = any($1)`,
      [[old.sessionId, recent.sessionId]],
    );
    expect(left.rows.map((r) => r.id)).toEqual([recent.sessionId]);
    await expect(db.query(`select public.purge_expired_sessions(0)`)).rejects.toThrow(
      /at least one month/,
    );
  });

  it('keeps old sessions with live bookings, but not cancelled bookings', async () => {
    const booked = await detailed('2025-01-01T00:00:00Z');
    const rescheduled = await detailed('2025-01-01T00:00:00Z');
    const cancelled = await detailed('2025-01-01T00:00:00Z');
    await db.query(
      `insert into public.bookings(session_id, provider_event_id, status)
       values ($1, 'retention-confirmed', 'confirmed'),
              ($2, 'retention-rescheduled', 'rescheduled'),
              ($3, 'retention-cancelled', 'cancelled')`,
      [booked.sessionId, rescheduled.sessionId, cancelled.sessionId],
    );
    await db.exec(`alter table public.sessions disable trigger sessions_set_updated_at`);
    await db.query(`update public.sessions set updated_at = registered_at where id = any($1)`, [
      [booked.sessionId, rescheduled.sessionId, cancelled.sessionId],
    ]);
    await db.exec(`alter table public.sessions enable trigger sessions_set_updated_at`);

    await db.query(`select public.purge_expired_sessions(12, $1)`, ['2026-10-01T00:00:00Z']);

    const kept = await db.query(`select 1 from public.sessions where id = $1`, [booked.sessionId]);
    const keptRescheduled = await db.query(`select 1 from public.sessions where id = $1`, [
      rescheduled.sessionId,
    ]);
    const purged = await db.query(`select 1 from public.sessions where id = $1`, [
      cancelled.sessionId,
    ]);
    const booking = await db.query(`select 1 from public.bookings where session_id = $1`, [
      booked.sessionId,
    ]);
    expect(kept.rows).toHaveLength(1);
    expect(keptRescheduled.rows).toHaveLength(1);
    expect(booking.rows).toHaveLength(1);
    expect(purged.rows).toHaveLength(0);
  });
});
