import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => db?.close());

async function newLead() {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  return { id, userId };
}

async function write(
  id: string,
  owner: string,
  text: string | null,
  { version = null, revision = 0 }: { version?: string | null; revision?: number } = {},
) {
  const { rows } = await db.query<{ result: string }>(
    "select save_needs_summary($1,$2,$3,$4,'asked',$5) as result",
    [id, owner, revision, version, text],
  );
  return rows[0]?.result;
}

async function read(id: string) {
  const { rows } = await db.query<{ needs_summary: { version: string; asked?: string } | null }>(
    'select needs_summary from sessions where id=$1',
    [id],
  );
  return rows[0]?.needs_summary;
}

it('allows only one editor per version, fences changed details and clears to automatic', async () => {
  const { id, userId } = await newLead();
  const text = 'متابعة اجتماع الفريق';
  expect(await read(id)).toBeNull();
  const results = await Promise.all([write(id, userId, text), write(id, userId, 'Other wording')]);
  expect(results).toEqual(['saved', 'conflict']);
  const saved = await read(id);
  expect(saved?.asked).toBe(text);
  await db.query(
    'update sessions set research=\'{"plan_details_revision": 0}\', details_revision=1 where id=$1',
    [id],
  );
  expect(await read(id)).toEqual(saved);
  expect(await write(id, userId, null, { version: saved!.version })).toBe('conflict');
  expect(await write(id, userId, null, { revision: 1, version: saved!.version })).toBe('saved');
  const cleared = await read(id);
  expect(cleared).toEqual({ version: expect.any(String) });
  expect(cleared!.version).not.toBe(saved!.version);
  expect(await write(id, userId, text, { revision: 1 })).toBe('conflict');
  expect(await write(id, userId, 'x'.repeat(241), { revision: 1, version: cleared!.version })).toBe(
    'invalid',
  );
});

it('refuses a different rep and a lead pending removal or erased', async () => {
  const { id, userId } = await newLead();
  const { userId: other } = await seedFixture(db, { cards: 0 });
  const {
    rows: [grants],
  } = await db.query(
    `select
      has_function_privilege('anon', 'save_needs_summary(uuid,uuid,int,uuid,text,text)', 'execute') as anon,
      has_function_privilege('authenticated', 'save_needs_summary(uuid,uuid,int,uuid,text,text)', 'execute') as authenticated,
      has_function_privilege('service_role', 'save_needs_summary(uuid,uuid,int,uuid,text,text)', 'execute') as service`,
  );
  expect(grants).toEqual({ anon: false, authenticated: false, service: true });
  expect(await write(id, other, 'Other wording')).toBe('missing');
  expect(await write(id, userId, 'Please send a sample.')).toBe('saved');
  const saved = await read(id);
  await db.query('select save_session_details($1,$2,$3,false)', [
    id,
    userId,
    JSON.stringify({ prospect_name: 'Sam Example', problems: ['Delivery'] }),
  ]);
  await db.query('select ensure_lead_page($1,$2)', [id, userId]);
  const pending = await db.query("select prospect_remove_session($1,$2,'first_visit') as pending", [
    id,
    userId,
  ]);
  expect(pending.rows).toEqual([{ pending: true }]);
  expect(await write(id, userId, 'Missing', { version: saved!.version, revision: 1 })).toBe(
    'missing',
  );
  await db.query("select prospect_remove_session($1,$2,'answers')", [id, userId]);
  expect(await read(id)).toBeUndefined();
  expect(await write(id, userId, 'Missing')).toBe('missing');
});

it('purges the wording with a lead beyond retention', async () => {
  const { id, userId } = await newLead();
  expect(await write(id, userId, 'Please send availability.')).toBe('saved');
  await db.query("select purge_expired_sessions(12, now() + interval '13 months')");
  expect(await read(id)).toBeUndefined();
});
