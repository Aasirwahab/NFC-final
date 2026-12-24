import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const oldRep = 'a0000000-0000-4000-8000-000000000001';
const newRep = 'a0000000-0000-4000-8000-000000000002';
const otherRep = 'a0000000-0000-4000-8000-000000000003';
let db: TestDb;

beforeAll(async () => {
  db = await createTestDb('20261224110000');
  await db.query('insert into auth.users(id) values ($1)', [oldRep]);
  await db.exec(readFileSync('supabase/migrations/20261224110000_onboarding.sql', 'utf8'));
  // Shape supplied by the other branch, represented only in this disposable database.
  await db.exec(`
    alter table public.playbook_entries add column headline text, add column price text,
      add column is_default boolean not null default false;
    create unique index test_one_default on public.playbook_entries(user_id) where is_default;
  `);
  await db.query('insert into auth.users(id) values ($1), ($2)', [newRep, otherRep]);
});

afterAll(async () => db?.close());

const save = (
  user: string,
  cards: object[],
  selected: string[] | null = null,
  fallback: string | null = null,
) =>
  db.query('select public.save_rep_offers($1, $2::jsonb, $3, $4)', [
    user,
    JSON.stringify(cards),
    fallback,
    selected,
  ]);

const offer = (topic: string, headline: string) => ({
  topic,
  headline,
  price: '£25 per van',
  example: 'https://northwind.example/demo',
  steps: ['Pick a van', 'Book a fitting'],
});

const rows = async (user: string) =>
  (
    await db.query(
      'select problem, headline, price, resource_url, checks, is_default from playbook_entries where user_id = $1 order by problem',
      [user],
    )
  ).rows;

it('keeps previously created accounts out of onboarding', async () => {
  expect(
    (await db.query('select user_id, step, practice, finished_at from rep_setup')).rows,
  ).toEqual([{ user_id: oldRep, step: 3, practice: 'removed', finished_at: expect.any(Date) }]);
});

it('updates the same case-insensitive topic and moves the default within one rep', async () => {
  await save(otherRep, [offer('More customers', 'Find more customers')]);
  await save(newRep, [offer('Fleet tracking', 'Find a van')], ['Fleet tracking', 'Plain topic']);
  await save(
    newRep,
    [offer('FLEET TRACKING', 'Find any van'), offer('Dashboards', 'See the fleet')],
    ['Dashboards'],
    'dashboards',
  );
  expect(await rows(newRep)).toEqual([
    {
      problem: 'Dashboards',
      headline: 'See the fleet',
      price: '£25 per van',
      resource_url: 'https://northwind.example/demo',
      checks: ['Pick a van', 'Book a fitting'],
      is_default: true,
    },
    {
      problem: 'Fleet tracking',
      headline: 'Find any van',
      price: '£25 per van',
      resource_url: 'https://northwind.example/demo',
      checks: ['Pick a van', 'Book a fitting'],
      is_default: false,
    },
  ]);
  expect(await rows(otherRep)).toEqual([expect.objectContaining({ is_default: true })]);

  const before = await rows(newRep);
  await expect(
    save(newRep, [
      offer('Dashboards', 'Edited'),
      {
        ...offer('Too many steps', 'Bad fixture'),
        steps: ['One', 'Two', 'Three', 'Four'],
      },
    ]),
  ).rejects.toThrow(/check/);
  expect(await rows(newRep)).toEqual(before);

  const clear = { topic: 'Dashboards', headline: '', price: '', example: '', steps: [] };
  await save(newRep, [clear]);
  expect(await rows(newRep)).toEqual([
    expect.objectContaining({ problem: 'Dashboards', is_default: false, headline: null }),
    expect.objectContaining({ problem: 'Fleet tracking', is_default: true }),
  ]);
});

it('keeps the write RPC private to the service role', async () => {
  const { rows: grants } = await db.query(`
    select role, has_function_privilege(role, 'public.save_rep_offers(uuid,jsonb,text,text[],uuid)', 'execute') as allowed
    from unnest(array['anon', 'authenticated', 'service_role']) as roles(role)
  `);
  expect(grants).toEqual([
    { role: 'anon', allowed: false },
    { role: 'authenticated', allowed: false },
    { role: 'service_role', allowed: true },
  ]);
});
