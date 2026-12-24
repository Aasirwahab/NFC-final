import { beforeAll, afterAll, it, expect } from 'vitest';
import { createTestDb, type TestDb } from './harness';
let db: TestDb;
const a = crypto.randomUUID(),
  b = crypto.randomUUID(),
  first = 'a'.repeat(64),
  second = 'b'.repeat(64);
const issue = (rep: string, key: string) =>
  db.query('select setup_link($1,$2,$3)', [rep, key, JSON.stringify({ name: rep })]);
const call = async (key: string, patch = {}) =>
  (
    await db.query<{ result: unknown }>('select setup_agent($1,$2) result', [
      key,
      JSON.stringify(patch),
    ])
  ).rows[0]!.result;
beforeAll(async () => {
  db = await createTestDb();
  await db.query('insert into auth.users(id) values ($1),($2)', [a, b]);
});
afterAll(async () => db?.close());
it('expires, rotates, isolates and cancels links', async () => {
  await issue(a, first);
  await db.exec('update rep_setup set agent_until=now()');
  expect(await call(first)).toBeNull();
  await issue(a, second);
  expect(await call(first, { name: 'Other' })).toBeNull();
  await issue(b, first);
  expect(await call(first)).toMatchObject({ seed: { name: b } });
  await issue(b, '');
  expect(await call(first)).toBeNull();
  expect(await call(second, { role: 'Sales' })).toEqual(await call(second, { role: 'Sales' }));
  expect((await db.query('select agent_writes from rep_setup where user_id=$1', [a])).rows).toEqual(
    [{ agent_writes: 1 }],
  );
});
it('rolls everything back on a late offer failure, then seals the draft on approval', async () => {
  const approve = (cards: object[]) =>
    db.query('select approve_setup($1,$2)', [
      a,
      JSON.stringify({ profile: { full_name: 'Dana' }, business: { company_name: 'Desk' }, cards }),
    ]);
  await expect(
    approve([{ topic: 'Desk', headline: 'x'.repeat(101), steps: [] }]),
  ).rejects.toThrow();
  expect((await db.query('select * from profiles where id=$1', [a])).rows).toEqual([]);
  expect((await db.query('select * from business_profiles where user_id=$1', [a])).rows).toEqual(
    [],
  );
  expect(await call(second)).toMatchObject({ draft: { role: 'Sales' } });
  await approve([]);
  expect(await call(second, { role: 'New' })).toBeNull();
  expect((await db.query('select full_name from profiles where id=$1', [a])).rows).toEqual([
    { full_name: 'Dana' },
  ]);
});

it('caps changed writes, permits retries, and erases the link with the account', async () => {
  await issue(b, first);
  for (let i = 1; i <= 20; i++)
    expect(await call(first, { role: String(i) })).toMatchObject({ draft: { role: String(i) } });
  expect(await call(first, { role: '21' })).toEqual({ limit: true });
  expect(await call(first, { role: '20' })).toMatchObject({ draft: { role: '20' } });
  await db.query('delete from auth.users where id=$1', [b]);
  expect(await call(first)).toBeNull();
});
it('keeps both draft and approval RPCs service-only', async () => {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rows } = await db.query(
      "select has_function_privilege($1,oid,'execute') allowed from pg_proc where proname in ('approve_setup','setup_agent','setup_link')",
      [role],
    );
    expect(rows).toEqual(Array(3).fill({ allowed: role === 'service_role' }));
  }
});
it('saves profile, plain topics, offers and portfolio content together', async () => {
  const id = crypto.randomUUID();
  await db.query('insert into auth.users(id) values ($1)', [id]);
  await db.query('select approve_setup($1,$2)', [
    id,
    JSON.stringify({
      profile: { full_name: 'Jo Example', contact_email: 'jo@example.test' },
      business: { company_name: 'Desk', website: 'https://desk.example/' },
      proof: 'Sample',
      faq: 'Why?\nFaster',
      topics: ['One', 'Two'],
      cards: [{ topic: 'One', headline: 'First', price: '£10', steps: ['Try'] }],
    }),
  ]);
  expect(
    (await db.query('select topic from knowledge_base where user_id=$1 order by topic', [id])).rows,
  ).toEqual([{ topic: 'faq' }, { topic: 'proof' }]);
  expect(
    (
      await db.query(
        'select problem,headline from playbook_entries where user_id=$1 order by problem',
        [id],
      )
    ).rows,
  ).toEqual([
    { problem: 'One', headline: 'First' },
    { problem: 'Two', headline: null },
  ]);
});
it('rotates to an empty draft, protects blanks and preserves untouched profile links', async () => {
  const id = crypto.randomUUID();
  await db.query('insert into auth.users(id) values ($1)', [id]);
  const profile = {
    full_name: 'Example',
    booking_url: 'https://desk.example/book',
    linkedin_url: 'https://www.linkedin.com/in/demo-rep',
  };
  const approve = (patch: object) =>
    db.query('select approve_setup($1,$2)', [id, JSON.stringify({ profile: patch })]);
  await approve(profile);
  await issue(id, first);
  await call(first, { company: 'Old' });
  await db.query('select setup_link($1,$2,$3)', [
    id,
    second,
    JSON.stringify({ role: '', name: 'Example' }),
  ]);
  expect
    .soft(await call(second, { role: 'Sales' }))
    .toEqual({ seed: { role: '', name: 'Example' }, draft: {} });
  await approve({ title: 'Rep' });
  expect(
    (await db.query('select full_name,booking_url,linkedin_url from profiles where id=$1', [id]))
      .rows,
  ).toEqual([profile]);
});
