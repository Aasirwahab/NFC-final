import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';
import { runDemoSeed } from '../../scripts/demo/seed-demo.mjs';
import { readPlan } from '@/lib/enrich/plan';
import { factsSchema } from '@/lib/enrich/person/types';

const env = { SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'test-only' };
const quiet = () => {};
let db: TestDb;
let userId: string;
const tables = ['profiles', 'events', 'cards', 'sessions', 'lead_profile'];

beforeAll(async () => {
  db = await createTestDb();
  ({ userId } = await seedFixture(db, { cards: 0 }));
});
afterAll(async () => {
  await db?.close();
});

// Supabase's client builds the actual REST requests. Only the PostgREST transport is
// substituted, using PGlite for the same conflict targets, predicates and FK cascades.
const pgliteFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const table = url.pathname.split('/').at(-1)!;
  expect(url.origin).toBe(env.SUPABASE_URL);
  expect(tables).toContain(table);
  const values: unknown[] = [];
  const bind = (value: unknown) => `$${values.push(value)}`;
  const where = () =>
    [...url.searchParams]
      .filter(([key]) => key !== 'select')
      .map(([column, filter]) => {
        expect(['id', 'user_id']).toContain(column);
        if (filter.startsWith('eq.')) return `${column} = ${bind(filter.slice(3))}`;
        expect(filter).toMatch(/^in\.\([0-9a-f,-]+\)$/);
        return `${column} in (${filter.slice(4, -1).split(',').map(bind).join(', ')})`;
      })
      .join(' and ');

  if (request.method === 'GET') {
    expect(url.searchParams.get('select')).toBe('id');
    return Response.json(
      (await db.query(`select id from public.${table} where ${where()}`, values)).rows,
    );
  }
  if (request.method === 'DELETE') {
    await db.query(`delete from public.${table} where ${where()}`, values);
  } else {
    expect(request.method).toBe('POST');
    expect(request.headers.get('prefer')).toContain('resolution=ignore-duplicates');
    expect(url.searchParams.get('on_conflict')).toBe('id');
    const payload = await request.json();
    const rows = Array.isArray(payload) ? payload : [payload];
    const columns = Object.keys(rows[0]);
    expect(columns.every((column) => /^[a-z_]+$/.test(column))).toBe(true);
    const tuples = rows.map((row) => `(${columns.map((column) => bind(row[column])).join(', ')})`);
    await db.query(
      `insert into public.${table} (${columns.join(', ')}) values ${tuples.join(', ')} on conflict (id) do nothing`,
      values,
    );
  }
  return new Response(null, { status: 204 });
};

const snapshot = async (rep: string) =>
  Object.fromEntries(
    await Promise.all(
      tables
        .slice(1)
        .map(
          async (table) =>
            [
              table,
              (
                await db.query<Record<string, unknown>>(
                  `select * from public.${table} where user_id = $1 order by id`,
                  [rep],
                )
              ).rows,
            ] as const,
        ),
    ),
  );

it('seeds three labelled leads, preserves their state on retry, and removes only demo rows', async () => {
  const other = await seedFixture(db, { cards: 0 });
  const run = (rep: string, ...flags: string[]) =>
    runDemoSeed(['--user-id', rep, '--yes', ...flags], env, pgliteFetch, quiet);
  const unrelatedId = crypto.randomUUID();
  await db.query('select public.create_rep_lead($1, $2)', [unrelatedId, userId]);
  const original = await snapshot(userId);
  await run(other.userId);
  const otherRep = await snapshot(other.userId);

  await run(userId);
  const seeded = await snapshot(userId);
  const sample = seeded.sessions!.filter(({ id }) => id !== unrelatedId);
  expect(sample).toHaveLength(3);
  for (const lead of sample) {
    expect(lead).toMatchObject({
      prospect_name: expect.stringMatching(/^Demo: /),
      prospect_company: expect.stringMatching(/^Demo: /),
      problems: [expect.any(String)],
      custom_problems: expect.any(String),
      memorable_info: expect.stringMatching(/^Demo private note:/),
      details_completed_at: expect.any(Date),
    });
  }
  const featured = sample.find(({ generated_pitch }) => generated_pitch)!;
  expect(featured).toMatchObject({
    enrichment_status: 'completed',
    card_id: expect.any(String),
    pitch_approved_revision: featured.details_revision,
  });
  expect(readPlan(featured.research)).toBeTruthy();
  expect(featured.generated_pitch).not.toContain(featured.memorable_info);
  expect(seeded.cards).toMatchObject([{ id: featured.card_id, status: 'assigned' }]);
  expect(seeded.lead_profile).toMatchObject([
    { session_id: featured.id, status: 'done', url: featured.linkedin_url },
  ]);
  expect(factsSchema.safeParse(seeded.lead_profile?.[0]?.facts).success).toBe(true);
  await db.query("select public.queue_no_tap_followups(now() + interval '2 days')");
  expect((await db.query('select * from public.jobs')).rows).toHaveLength(0);

  await run(userId);
  expect(await snapshot(userId)).toEqual(seeded);
  await run(userId, '--remove');
  await run(userId, '--remove');
  expect(await snapshot(userId)).toEqual(original);
  expect(await snapshot(other.userId)).toEqual(otherRep);
});

it('refuses a non-local URL unless both production flags match, before contacting Supabase', async () => {
  const network = vi.fn(pgliteFetch);
  for (const flags of [
    [],
    ['--production'],
    ['--confirm-user-id', userId],
    ['--production', '--confirm-user-id', crypto.randomUUID()],
  ]) {
    await expect(
      runDemoSeed(
        ['--user-id', userId, '--yes', ...flags],
        { ...env, SUPABASE_URL: 'https://localhost.example.invalid' },
        network,
        quiet,
      ),
    ).rejects.toThrow(/Non-local URLs/);
  }
  expect(network).not.toHaveBeenCalled();
});

it('prints the dry run without a request and verifies the profile before any write', async () => {
  const network = vi.fn(pgliteFetch);
  const log = vi.fn();
  await runDemoSeed(['--user-id', userId], env, network, log);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Dry run'));
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Demo: Mira Vellin'));
  expect(network).not.toHaveBeenCalled();

  await expect(
    runDemoSeed(['--user-id', crypto.randomUUID(), '--yes'], env, network, quiet),
  ).rejects.toThrow('No profile exists');
  expect(network).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0]?.[1]?.method).toBe('GET');
});
