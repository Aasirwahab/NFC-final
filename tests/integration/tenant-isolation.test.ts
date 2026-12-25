import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

/**
 * Tenant isolation, generated from the catalog.
 *
 * Two layers protect one rep's data from another:
 *   1. T-017: the API roles hold no table or function privilege at all.
 *   2. RLS owner policies, kept as a backstop if a grant ever comes back.
 *
 * Both are proven here for EVERY table and function in `public`, read from the
 * catalog, so a table added by a later migration is covered without editing this
 * file. Layer 2 is exercised by granting the API roles everything INSIDE a
 * transaction that is rolled back, which is exactly the regression it must survive.
 *
 * A table that cannot be seeded below is listed in UNSEEDED with a reason, and a
 * new table that is missing from both SEEDS and UNSEEDED fails the suite: it must
 * be given isolation data or an explicit exemption.
 */

let db: TestDb;

type Ctx = { u: string; s: string; e: string; c: string; code: string; n: string };
type Seed = { table: string; sql: (x: Ctx) => string; childOfSession?: boolean };

const q = (v: string) => `'${v}'`;

const SEEDS: Seed[] = [
  {
    table: 'profiles',
    sql: (x) => `insert into public.profiles (id, full_name) values (${q(x.u)}, 'F${x.n}')`,
  },
  {
    table: 'events',
    sql: (x) => `insert into public.events (user_id, name) values (${q(x.u)}, 'E${x.n}')`,
  },
  {
    table: 'cards',
    sql: (x) => `insert into public.cards (user_id, code) values (${q(x.u)}, 'ZQ${x.n}')`,
  },
  {
    table: 'sessions',
    sql: (x) =>
      `insert into public.sessions (id, user_id, card_id, event_id, event_sequence_number, colour_tag, registered_by)
       values (gen_random_uuid(), ${q(x.u)}, ${q(x.c)}, ${q(x.e)}, 99, 'red', 'rep')`,
  },
  {
    table: 'business_profiles',
    sql: (x) =>
      `insert into public.business_profiles (user_id, company_name) values (${q(x.u)}, 'Co${x.n}')`,
  },
  {
    table: 'knowledge_base',
    sql: (x) =>
      `insert into public.knowledge_base (user_id, topic, content) values (${q(x.u)}, 't${x.n}', 'c')`,
  },
  {
    table: 'playbook_entries',
    sql: (x) =>
      `insert into public.playbook_entries (user_id, problem) values (${q(x.u)}, 'p${x.n}')`,
  },
  {
    table: 'rep_setup',
    sql: (x) => `insert into public.rep_setup (user_id, step) values (${q(x.u)}, 2)`,
  },
  {
    table: 'showcase_items',
    sql: (x) =>
      `insert into public.showcase_items (user_id, kind, title, url) values (${q(x.u)}, 'link', 'T','https://example.com/${x.n}')`,
  },
  {
    table: 'showcase_quote',
    sql: (x) => `insert into public.showcase_quote (user_id, quote) values (${q(x.u)}, 'q${x.n}')`,
  },
  {
    table: 'card_batches',
    sql: (x) => `insert into public.card_batches (user_id, size) values (${q(x.u)}, 5)`,
  },
  {
    table: 'card_orders',
    sql: (x) => `insert into public.card_orders (user_id, quantity) values (${q(x.u)}, 5)`,
  },
  {
    table: 'weekly_digests',
    sql: (x) =>
      `insert into public.weekly_digests (user_id, week_start) values (${q(x.u)}, '2026-12-0${(Number(x.n) % 7) + 1}')`,
  },
  {
    table: 'jobs',
    sql: (x) => `insert into public.jobs (type, user_id) values ('enrich', ${q(x.u)})`,
  },
  {
    table: 'card_leads',
    sql: (x) =>
      `insert into public.card_leads (user_id, card_id, name, email, consent_version) values (${q(x.u)}, ${q(x.c)}, 'L', 'l${x.n}@example.com', 'v1')`,
  },
  {
    table: 'prospect_removals',
    sql: (x) =>
      `insert into public.prospect_removals (user_id, event_id, proof) values (${q(x.u)}, ${q(x.e)}, 'answers')`,
  },
  {
    table: 'event_digests',
    sql: (x) => `insert into public.event_digests (event_id, round) values (${q(x.e)}, 1)`,
  },
  {
    table: 'pitch_ratings',
    sql: (x) =>
      `insert into public.pitch_ratings (session_id, user_id, pitch, rating) values (${q(x.s)}, ${q(x.u)}, 'pitch${x.n}', 1)`,
    childOfSession: true,
  },
  {
    table: 'chat_unanswered',
    sql: (x) =>
      `insert into public.chat_unanswered (session_id, user_id, question) values (${q(x.s)}, ${q(x.u)}, 'Q${x.n}?')`,
    childOfSession: true,
  },
  {
    table: 'session_events',
    sql: (x) => `insert into public.session_events (session_id, type) values (${q(x.s)}, 'viewed')`,
    childOfSession: true,
  },
  {
    table: 'chat_messages',
    sql: (x) =>
      `insert into public.chat_messages (session_id, role, content) values (${q(x.s)}, 'user', 'hi ${x.n}')`,
    childOfSession: true,
  },
  {
    table: 'bookings',
    sql: (x) =>
      `insert into public.bookings (session_id, provider_event_id) values (${q(x.s)}, 'b${x.n}')`,
    childOfSession: true,
  },
  {
    table: 'lead_profile',
    sql: (x) =>
      `insert into public.lead_profile (session_id, user_id, url) values (${q(x.s)}, ${q(x.u)}, 'https://www.linkedin.com/in/p${x.n}')`,
    childOfSession: true,
  },
  {
    table: 'followup_drafts',
    sql: (x) =>
      `insert into public.followup_drafts (session_id, channel, draft_text) values (${q(x.s)}, 'email', 'd${x.n}')`,
    childOfSession: true,
  },
  {
    table: 'followup_draft_versions',
    sql: (x) =>
      `insert into public.followup_draft_versions (draft_id, session_id, channel, origin, body, gate_status)
       values ((select id from public.followup_drafts where session_id = ${q(x.s)} limit 1),
               ${q(x.s)}, 'email', 'own', 'v${x.n}', 'unchecked')`,
    childOfSession: true,
  },
  {
    table: 'followup_events',
    sql: (x) =>
      `insert into public.followup_events (session_id, kind) values (${q(x.s)}, 'marked_replied')`,
    childOfSession: true,
  },
  {
    table: 'followup_reminders',
    sql: (x) =>
      `insert into public.followup_reminders (session_id, user_id, draft_version_id, channel, due_at, timezone, status, ended_reason, ended_at)
       values (${q(x.s)}, ${q(x.u)},
               (select id from public.followup_draft_versions where session_id = ${q(x.s)} limit 1),
               'email', now(), 'UTC', 'done', 'sent', now())`,
    childOfSession: true,
  },
  {
    table: 'prospect_requests',
    sql: (x) =>
      `insert into public.prospect_requests (session_id, kind, channel, contact_value, consent_version, requester_token_hash)
       values (${q(x.s)}, 'details', 'email', 'p${x.n}@example.com', 'v1', md5('h${x.n}') || md5('i${x.n}'))`,
    childOfSession: true,
  },
  {
    table: 'autopilot_settings',
    sql: (x) => `insert into public.autopilot_settings (user_id) values (${q(x.u)})`,
  },
  {
    // No policy on purpose: a rep never reads mailbox tokens, not even their own.
    table: 'mailbox_connections',
    sql: (x) =>
      `insert into public.mailbox_connections (user_id, provider, address) values (${q(x.u)}, 'fake', 'm${x.n}@example.com')`,
  },
  {
    table: 'do_not_contact',
    sql: (x) =>
      `insert into public.do_not_contact (user_id, address_hash, reason) values (${q(x.u)}, md5('a${x.n}') || md5('b${x.n}'), 'opted_out')`,
  },
  {
    table: 'autopilot_sends',
    sql: (x) =>
      `insert into public.autopilot_sends (session_id, user_id, kind, state, reason) values (${q(x.s)}, ${q(x.u)}, 'first', 'held', 'no_topic')`,
    childOfSession: true,
  },
  {
    table: 'autopilot_dispatches',
    sql: (x) =>
      `insert into public.autopilot_dispatches (attempt_id, user_id, mailbox_key, dispatched_at)
       values (gen_random_uuid(), ${q(x.u)}, md5('m${x.n}') || md5('b${x.n}'), now())`,
  },
  {
    table: 'autopilot_events',
    sql: (x) =>
      `insert into public.autopilot_events (session_id, user_id, kind) values (${q(x.s)}, ${q(x.u)}, 'replied')`,
    childOfSession: true,
  },
  {
    table: 'lead_email_finder',
    sql: (x) =>
      `insert into public.lead_email_finder (session_id, user_id, status, email)
       values (${q(x.s)}, ${q(x.u)}, 'found', 'lead${x.n}@example.com')`,
    childOfSession: true,
  },
  {
    table: 'joined_lead_captures',
    sql: (x) =>
      `insert into public.joined_lead_captures (source_id, session_id, save_id, captured_at, details)
       values (gen_random_uuid(), ${q(x.s)}, gen_random_uuid(), now(), '{"prospect_name":"Example"}')`,
    childOfSession: true,
  },
  {
    table: 'email_finder_budget',
    sql: (x) =>
      `insert into public.email_finder_budget (user_id, day, calls) values (${q(x.u)}, current_date, 1)`,
  },
  {
    table: 'email_finder_suppressions',
    sql: (x) =>
      `insert into public.email_finder_suppressions (user_id, identity_hash)
       values (${q(x.u)}, encode(sha256(convert_to('fixture-${x.n}', 'UTF8')), 'hex'))`,
  },
  {
    table: 'crm_oauth',
    sql: (x) =>
      `insert into public.crm_oauth (user_id, nonce, expires_at)
       values (${q(x.u)}, 'nonce-${x.n}', now() + interval '5 minutes')`,
  },
  {
    table: 'crm_connections',
    sql: (x) =>
      `insert into public.crm_connections (user_id, account_id, token_cipher)
       values (${q(x.u)}, '${x.n}', 'v1.test-fixture')`,
  },
  {
    table: 'crm_sync',
    sql: (x) => `insert into public.crm_sync (session_id, user_id) values (${q(x.s)}, ${q(x.u)})`,
    childOfSession: true,
  },
  {
    table: 'crm_exported',
    sql: (x) => `insert into public.crm_exported (session_id) values (${q(x.s)})`,
    childOfSession: true,
  },
  {
    // One row for everyone, made by the migration: whether TEAMS_ENABLED is on.
    table: 'team_switch',
    sql: () => 'insert into public.team_switch default values on conflict do nothing',
  },
  // Teams: service-only, no policy. A rep reads their team through functions that check membership.
  {
    table: 'teams',
    sql: (x) => `insert into public.teams (id, name) values (md5('team${x.n}')::uuid, 'T${x.n}')`,
  },
  {
    table: 'team_members',
    sql: (x) =>
      `insert into public.team_members (team_id, user_id, role) values (md5('team${x.n}')::uuid, ${q(x.u)}, 'manager')`,
  },
  {
    table: 'team_invites',
    sql: (x) =>
      `insert into public.team_invites (team_id, email, role, token_hash, invited_by)
       values (md5('team${x.n}')::uuid, 'invited${x.n}@example.com', 'rep', md5('t${x.n}') || md5('u${x.n}'), ${q(x.u)})`,
  },
  {
    table: 'team_events',
    sql: (x) =>
      `insert into public.team_events (id, team_id, name) values (md5('shared${x.n}')::uuid, md5('team${x.n}')::uuid, 'E')`,
  },
  {
    table: 'team_event_links',
    sql: (x) =>
      `insert into public.team_event_links (event_id, team_event_id, user_id)
       values (${q(x.e)}, md5('shared${x.n}')::uuid, ${q(x.u)})`,
  },
  {
    table: 'team_leads',
    sql: (x) =>
      `insert into public.team_leads (session_id, team_event_id, user_id)
       values (${q(x.s)}, md5('shared${x.n}')::uuid, ${q(x.u)})`,
    childOfSession: true,
  },
  {
    table: 'team_report_links',
    sql: (x) =>
      `insert into public.team_report_links (team_event_id, token_hash, created_by)
       values (md5('shared${x.n}')::uuid, md5('r${x.n}') || md5('s${x.n}'), ${q(x.u)})`,
  },
  // Global, staff-only tables: no owner column, no policy; the API roles must see nothing.
  {
    table: 'early_access_requests',
    sql: (x) =>
      `insert into public.early_access_requests (name, email) values ('N', 'ea${x.n}@example.com')`,
  },
  {
    table: 'staff_alerts',
    sql: (x) => `insert into public.staff_alerts (event, reason_key) values ('e', 'k${x.n}')`,
  },
  {
    table: 'staff_audit_log',
    sql: (x) =>
      `insert into public.staff_audit_log (actor_email, action) values ('s@example.com', 'a${x.n}')`,
  },
  {
    // Service-only tombstones (one-way UID hashes, no owner): nobody may read them.
    table: 'erased_booking_uids',
    sql: (x) => `insert into public.erased_booking_uids (uid_hash) values ('h${x.u}${x.n}')`,
  },
  {
    table: 'deleted_session_markers',
    sql: (x) =>
      `insert into public.deleted_session_markers (session_id, user_id)
       values (gen_random_uuid(), ${q(x.u)})`,
  },
  {
    table: 'screen_card_codes',
    sql: (x) => `insert into public.screen_card_codes (code, issued_at) values ('SC${x.n}', now())`,
  },
];

/** Tables with no seed here, each with the reason. Keep this empty if you can. */
const UNSEEDED: Record<string, string> = {};

type Person = { userId: string; ctx: Ctx; keys: Map<string, Set<string>> };

let a: Person;
let b: Person;
let nextN = 1;
const counts = new Map<string, number>();

async function seedPerson(): Promise<Person> {
  const before = await tableKeys();
  const f = await seedFixture(db, { cards: 2 });
  const card = await db.query<{ id: string }>(`select id from public.cards where code = $1`, [
    f.codes[0],
  ]);
  const s = crypto.randomUUID();
  await db.query(`select * from public.register_card($1, $2, $3, $4, 'rep', null)`, [
    s,
    f.codes[0],
    f.eventId,
    f.userId,
  ]);
  const ctx: Ctx = {
    u: f.userId,
    s,
    e: f.eventId,
    c: card.rows[0]!.id,
    code: f.codes[0]!,
    n: String(nextN++),
  };
  // Rows that need no new parent: everything except the three tables the fixture already made.
  for (const seed of SEEDS) {
    if (['profiles', 'events', 'cards', 'sessions'].includes(seed.table)) continue;
    await db.query(seed.sql(ctx));
  }
  // The rows this person caused to exist, by primary key, in every table.
  const keys = new Map<string, Set<string>>();
  for (const [t, after] of await tableKeys()) {
    keys.set(t, new Set([...after].filter((k) => !before.get(t)!.has(k))));
  }
  return { userId: f.userId, ctx, keys };
}

async function tableCounts(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const t of await publicTables()) {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from public.${t}`);
    out.set(t, r.rows[0]!.n);
  }
  return out;
}

const keyExprs = new Map<string, string>();

/** SQL that names a row by its primary key (or, with none, by its whole text). */
async function keyExpr(t: string): Promise<string> {
  if (!keyExprs.has(t)) {
    const { rows } = await db.query<{ attname: string }>(
      `select a.attname from pg_index i
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = ('public.' || quote_ident($1))::regclass and i.indisprimary
        order by a.attnum`,
      [t],
    );
    keyExprs.set(
      t,
      rows.length > 0
        ? `row(${rows.map((r) => `"${r.attname}"`).join(', ')})::text`
        : `md5("${t}"::text)`,
    );
  }
  return keyExprs.get(t)!;
}

async function tableKeys(): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const t of await publicTables()) {
    const r = await db.query<{ k: string }>(`select ${await keyExpr(t)} as k from public."${t}"`);
    out.set(t, new Set(r.rows.map((x) => x.k)));
  }
  return out;
}

async function publicTables(): Promise<string[]> {
  const { rows } = await db.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
  );
  return rows.map((r) => r.relname);
}

async function firstColumn(t: string): Promise<string> {
  const r = await db.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1 order by ordinal_position limit 1`,
    [t],
  );
  return r.rows[0]!.column_name;
}

type Policy = {
  tablename: string;
  cmd: string;
  roles: string[];
  qual: string | null;
  with_check: string | null;
};
let policies: Policy[] = [];

beforeAll(async () => {
  db = await createTestDb();
  // Global rows first so they exist for both people's counts.
  a = await seedPerson();
  for (const [t, n] of await tableCounts()) counts.set(t, n);
  b = await seedPerson();
  const pol = await db.query<Policy>(
    `select tablename, cmd, roles::text[] as roles, qual, with_check from pg_policies where schemaname = 'public'`,
  );
  policies = pol.rows;
});
afterAll(async () => {
  await db.close();
});

const hasPolicy = (table: string, cmds: string[]) =>
  policies.some((p) => p.tablename === table && cmds.includes(p.cmd));

/** Run `fn` as the API role inside a transaction that is always rolled back. */
async function asRole<T>(
  role: 'anon' | 'authenticated',
  userId: string | null,
  grants: boolean,
  fn: () => Promise<T>,
): Promise<T> {
  await db.exec('begin');
  try {
    if (grants) {
      await db.exec('grant all on all tables in schema public to anon, authenticated');
      await db.exec('grant all on all sequences in schema public to anon, authenticated');
    }
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId ?? '']);
    await db.exec(`set local role ${role}`);
    return await fn();
  } finally {
    await db.exec('rollback');
  }
}

async function attempt(
  sql: string,
): Promise<
  { ok: true; rows: number; selected: number; keys: string[] } | { ok: false; msg: string }
> {
  await db.exec('savepoint sp');
  try {
    const r = await db.query(sql);
    return {
      ok: true,
      rows: r.affectedRows ?? 0,
      selected: r.rows.length,
      keys: r.rows.map((x) => String((x as { k?: unknown }).k ?? '')),
    };
  } catch (e) {
    return { ok: false, msg: (e as Error).message };
  } finally {
    await db.exec('rollback to savepoint sp');
  }
}

// A foreign-key refusal on A's own visible row is not a leak: it proves the row was A's.
const DENIED_OR_OWN_FK = /permission denied|row-level security|foreign key constraint/i;
const DENIED = /permission denied|row-level security/i;

describe('tenant isolation: coverage', () => {
  it('seeds every table in public, or exempts it with a reason', async () => {
    const tables = await publicTables();
    const known = new Set([...SEEDS.map((s) => s.table), ...Object.keys(UNSEEDED)]);
    expect(tables.filter((t) => !known.has(t))).toEqual([]);
    expect([...known].filter((t) => !tables.includes(t))).toEqual([]);
  });

  it('gave each person at least one row in every seeded owner table', () => {
    for (const s of SEEDS) expect(counts.get(s.table), s.table).toBeGreaterThan(0);
  });
});

describe('tenant isolation: policies (catalog audit)', () => {
  it('every policy is for authenticated only and is tied to auth.uid()', () => {
    expect(policies.length).toBeGreaterThan(0);
    for (const p of policies) {
      const where = `${p.tablename}/${p.cmd}`;
      expect(p.roles, where).toEqual(['authenticated']);
      const text = `${p.qual ?? ''} ${p.with_check ?? ''}`;
      expect(text, where).toMatch(/auth\.uid\(\)/);
      expect(text, where).not.toMatch(/^\s*true\s*$/i);
    }
  });

  it('every write-capable policy constrains the row it writes', () => {
    for (const p of policies.filter((x) => ['ALL', 'INSERT', 'UPDATE'].includes(x.cmd))) {
      // ALL/UPDATE fall back to the USING clause for new rows when WITH CHECK is null;
      // INSERT has no USING, so it must carry its own check.
      const guard = p.cmd === 'INSERT' ? p.with_check : (p.with_check ?? p.qual);
      expect(guard, `${p.tablename}/${p.cmd}`).toMatch(/auth\.uid\(\)/);
    }
  });
});

describe('tenant isolation: API roles hold no table privilege (T-017)', () => {
  for (const role of ['anon', 'authenticated'] as const) {
    it(`${role} is refused select, insert, update and delete on every table`, async () => {
      for (const t of await publicTables()) {
        const col = await firstColumn(t);
        const stmts = [
          `select * from public.${t} limit 1`,
          `insert into public.${t} default values`,
          `update public.${t} set "${col}" = "${col}"`,
          `delete from public.${t}`,
        ];
        await asRole(role, role === 'authenticated' ? a.userId : null, false, async () => {
          for (const sql of stmts) {
            const r = await attempt(sql);
            expect(r.ok, `${role}: ${sql}`).toBe(false);
            if (!r.ok) expect(r.msg, `${role}: ${sql}`).toMatch(/permission denied/i);
          }
        });
      }
    });
  }
});

describe('tenant isolation: RLS alone, with every grant forced open', () => {
  it('anon reads and changes nothing, and cannot insert, in any table', async () => {
    for (const t of await publicTables()) {
      const k = await keyExpr(t);
      const col = await firstColumn(t);
      const seed = SEEDS.find((x) => x.table === t)!;
      await asRole('anon', null, true, async () => {
        const sel = await attempt(`select ${k} as k from public."${t}"`);
        expect(sel.ok && sel.keys, `anon select ${t}`).toEqual([]);

        // A valid UPDATE and DELETE: default-deny RLS means no row, or an outright refusal.
        for (const sql of [
          `update public."${t}" set "${col}" = "${col}" returning ${k} as k`,
          `delete from public."${t}" returning ${k} as k`,
        ]) {
          const r = await attempt(sql);
          if (r.ok) expect(r.keys, `anon ${sql}`).toEqual([]);
          else expect(r.msg, `anon ${sql}`).toMatch(DENIED);
        }

        // A valid INSERT (the same statement the owner's own insert uses) must be refused
        // by RLS or privilege, not by some unrelated error.
        const ins = await attempt(seed.sql({ ...b.ctx, n: String(nextN++) }));
        expect(ins.ok, `anon insert ${t}`).toBe(false);
        if (!ins.ok) expect(ins.msg, `anon insert ${t}`).toMatch(DENIED);
      });
    }
  });

  it("rep A sees only A's rows in every table, and cannot update or delete B's", async () => {
    for (const t of await publicTables()) {
      const k = await keyExpr(t);
      // Where no policy opens the table A sees nothing at all.
      const own = hasPolicy(t, ['ALL', 'SELECT']) ? a.keys.get(t)! : new Set<string>();
      const theirs = b.keys.get(t)!;
      await asRole('authenticated', a.userId, true, async () => {
        const sel = await attempt(`select ${k} as k from public."${t}"`);
        expect(sel.ok, `select ${t}`).toBe(true);
        const seen = new Set(sel.ok ? sel.keys : []);
        expect([...seen].sort(), `A sees exactly A's rows in ${t}`).toEqual([...own].sort());
        expect(
          [...seen].filter((x) => theirs.has(x) && !own.has(x)),
          `B's rows visible to A in ${t}`,
        ).toEqual([]);

        const col = await firstColumn(t);
        const upd = await attempt(
          `update public."${t}" set "${col}" = "${col}" returning ${k} as k`,
        );
        if (upd.ok) {
          expect(
            upd.keys.filter((x) => !own.has(x)),
            `A updated rows that are not A's in ${t}`,
          ).toEqual([]);
        } else expect(upd.msg, `A update ${t}`).toMatch(DENIED);
        const del = await attempt(`delete from public."${t}" returning ${k} as k`);
        if (del.ok) {
          expect(
            del.keys.filter((x) => !own.has(x)),
            `A deleted rows that are not A's in ${t}`,
          ).toEqual([]);
        } else expect(del.msg, `A delete ${t}`).toMatch(DENIED_OR_OWN_FK);
      });
    }
  });

  it("rep A neither sees nor changes a rating that hangs off B's session, even with A's user id", async () => {
    // A historical mismatched row: A's user_id on B's session.
    await db.exec('begin');
    try {
      await db.query(
        `insert into public.pitch_ratings (session_id, user_id, pitch, rating)
         values ($1, $2, 'mismatched', 1)`,
        [b.ctx.s, a.userId],
      );
      await db.exec('grant all on all tables in schema public to anon, authenticated');
      await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [a.userId]);
      await db.exec('set local role authenticated');
      const sel = await attempt(`select pitch as k from public.pitch_ratings`);
      expect(sel.ok && sel.keys).not.toContain('mismatched');
      const upd = await attempt(
        `update public.pitch_ratings set reason = 'x' where pitch = 'mismatched' returning pitch as k`,
      );
      expect(upd.ok && upd.keys).toEqual([]);
      const del = await attempt(
        `delete from public.pitch_ratings where pitch = 'mismatched' returning pitch as k`,
      );
      expect(del.ok && del.keys).toEqual([]);
    } finally {
      await db.exec('rollback');
    }
  });

  it("rep A cannot insert a row that belongs to B, or hangs off B's session, in any table", async () => {
    const leaks: string[] = [];
    for (const seed of SEEDS) {
      const forged: Ctx[] = [{ ...b.ctx, n: String(nextN++) }];
      // Child tables: A's own user id, but B's session.
      if (seed.childOfSession) forged.push({ ...b.ctx, u: a.userId, n: String(nextN++) });
      for (const ctx of forged) {
        await asRole('authenticated', a.userId, true, async () => {
          const r = await attempt(seed.sql(ctx));
          const as = ctx.u === b.userId ? 'as B' : "on B's session";
          if (r.ok) leaks.push(`${seed.table} accepted a row ${as}`);
          else if (!DENIED.test(r.msg)) leaks.push(`${seed.table} ${as}: ${r.msg}`);
        });
      }
    }
    expect(leaks).toEqual([]);
  });

  it("rep A can still write A's own rows where an owner policy allows writes (policy is not deny-all)", async () => {
    // Positive control: if this fails the isolation checks above could be passing
    // only because everything is refused for everyone.
    await asRole('authenticated', a.userId, true, async () => {
      for (const t of ['knowledge_base', 'playbook_entries', 'showcase_items']) {
        const seed = SEEDS.find((s) => s.table === t)!;
        const r = await attempt(seed.sql({ ...a.ctx, n: String(nextN++) }));
        expect(r.ok, `A own insert ${t}`).toBe(true);
      }
    });
  });
});

describe('tenant isolation: functions', () => {
  type Fn = {
    fn: string;
    secdef: boolean;
    types: string[];
    anon: boolean;
    authed: boolean;
    src: string;
  };
  let fns: Fn[] = [];
  beforeAll(async () => {
    const { rows } = await db.query<{
      fn: string;
      secdef: boolean;
      types: string;
      anon: boolean;
      authed: boolean;
      src: string;
    }>(
      `select p.proname as fn, p.prosecdef as secdef, oidvectortypes(p.proargtypes) as types,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authed,
              p.prosrc as src
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1`,
    );
    fns = rows.map((r) => ({ ...r, types: r.types ? r.types.split(', ') : [] }));
  });

  it('every SECURITY DEFINER function an API role can execute checks the caller with auth.uid()', () => {
    expect(fns.length).toBeGreaterThan(0);
    const exposed = fns.filter((f) => f.secdef && (f.anon || f.authed));
    // Today none are exposed (T-017); if one is added it must authenticate the caller.
    const unchecked = exposed.filter((f) => !/auth\.uid\(\)/.test(f.src)).map((f) => f.fn);
    expect(unchecked).toEqual([]);
  });

  it('every function in public is refused to anon and authenticated when called', async () => {
    for (const f of fns) {
      const args = f.types.map((t) => `null::${t}`).join(', ');
      for (const role of ['anon', 'authenticated'] as const) {
        await asRole(role, role === 'authenticated' ? a.userId : null, false, async () => {
          const r = await attempt(`select public."${f.fn}"(${args})`);
          expect(r.ok, `${role} calls ${f.fn}`).toBe(false);
          if (!r.ok) expect(r.msg, `${role} calls ${f.fn}`).toMatch(/permission denied/i);
        });
      }
    }
  });
});
