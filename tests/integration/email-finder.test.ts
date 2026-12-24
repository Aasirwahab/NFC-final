import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 30_000);
afterAll(async () => {
  await db?.close();
});

async function lead(email: string | null = null) {
  const { userId } = await seedFixture(db, { cards: 0 });
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  await db.query(
    `update sessions set prospect_name='Sarah Lee', prospect_website='https://acme.test',
        prospect_email=$2, details_revision=1 where id=$1`,
    [id, email],
  );
  const enqueue = async (owner = userId, revision = 1) =>
    (
      await db.query<{ queued: boolean }>(
        `select enqueue_email_finder($1,$2,$3,'Sarah Lee','https://acme.test','sarah lee','acme.test') as queued`,
        [id, owner, revision],
      )
    ).rows[0]?.queued;
  const claim = async () =>
    (
      await db.query<{ id: string }>(
        `update jobs set status='running', attempts=1 where session_id=$1 and type='email_finder' returning id`,
        [id],
      )
    ).rows[0]!.id;
  return { id, userId, enqueue, claim };
}

it('requires the owner and current revision and skips a previously supplied email', async () => {
  const pending = await lead();
  const typed = await lead('sarah@other.test');
  expect(await pending.enqueue(typed.userId)).toBe(false);
  expect(await pending.enqueue(pending.userId, 0)).toBe(false);
  expect(await typed.enqueue()).toBe(false);
  expect(await pending.enqueue()).toBe(true);
  expect(await pending.enqueue()).toBe(false);
});

it('enforces a per-rep daily cap and checks erasure and lease at reservation', async () => {
  const pending = await lead();
  await pending.enqueue();
  const job = await pending.claim();
  const reserve = async (attempt = 1) =>
    (
      await db.query<{ name: string | null }>('select reserve_email_finder($1,$2,$3,$4) as name', [
        pending.id,
        pending.userId,
        job,
        attempt,
      ])
    ).rows[0]?.name;
  expect(await reserve(2)).toBeNull();
  for (let call = 0; call < 30; call++) expect(await reserve()).toBe('Sarah Lee');
  expect(await reserve()).toBe('');
  await db.query('update sessions set erasure_requested_at = now() where id=$1', [pending.id]);
  expect(await reserve()).toBeNull();
});

it('keeps a permanent tombstone on the lead, then cascades it when the lead is erased', async () => {
  const pending = await lead();
  await pending.enqueue();
  const job = await pending.claim();
  const args = [pending.id, pending.userId, job];
  await db.query("select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now())", args);
  await db.query('select review_found_email($1,$2,$3,false)', args);
  expect(await pending.enqueue()).toBe(false);
  expect(
    (
      await db.query(
        'select status,email,domain,name_key from lead_email_finder where session_id=$1',
        [pending.id],
      )
    ).rows,
  ).toEqual([{ status: 'removed', email: null, domain: null, name_key: null }]);
  await db.query('delete from sessions where id=$1', [pending.id]);
  expect(
    (await db.query('select 1 from lead_email_finder where session_id=$1', [pending.id])).rows,
  ).toEqual([]);
});

it('drops an in-flight result when an email arrives or the lead identity changes', async () => {
  for (const column of ['prospect_email', 'prospect_submitted_email', 'prospect_name']) {
    const pending = await lead();
    await pending.enqueue();
    const job = await pending.claim();
    await db.query(`update sessions set ${column} = 'changed@other.test' where id=$1`, [
      pending.id,
    ]);
    const { rows } = await db.query(
      "select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now()) as stored",
      [pending.id, pending.userId, job],
    );
    expect(rows).toEqual([{ stored: false }]);
  }
});

it('denies direct access to suggestions and finder functions for app roles', async () => {
  for (const role of ['anon', 'authenticated']) {
    const { rows } = await db.query(
      `select has_table_privilege($1,'public.lead_email_finder','SELECT') as read,
              has_function_privilege($1,'public.reserve_email_finder(uuid,uuid,uuid,integer)','EXECUTE') as call`,
      [role],
    );
    expect(rows).toEqual([{ read: false, call: false }]);
  }
});

it('skips a lead with a callback email supplied while the job was waiting', async () => {
  const pending = await lead();
  expect(await pending.enqueue()).toBe(true);
  const job = await pending.claim();
  await db.query(
    `insert into prospect_requests(session_id,kind,channel,contact_value,consent_version,requester_token_hash)
      values ($1,'details','email','sarah@other.test','v1',repeat('a',64))`,
    [pending.id],
  );
  expect(
    (
      await db.query('select reserve_email_finder($1,$2,$3,1) as name', [
        pending.id,
        pending.userId,
        job,
      ])
    ).rows,
  ).toEqual([{ name: null }]);
  expect(
    (await db.query('select 1 from email_finder_budget where user_id=$1', [pending.userId])).rows,
  ).toEqual([]);
});

it('supersedes the older job when the rep confirms an edited identity', async () => {
  const pending = await lead();
  expect(await pending.enqueue()).toBe(true);
  const older = await pending.claim();
  await db.query(
    "update sessions set prospect_name = 'Sarah Day', details_revision = 2 where id = $1",
    [pending.id],
  );
  expect(
    (
      await db.query(
        `select enqueue_email_finder($1,$2,2,'Sarah Day','https://acme.test','sarah day','acme.test') as queued`,
        [pending.id, pending.userId],
      )
    ).rows,
  ).toEqual([{ queued: true }]);
  expect((await db.query('select status from jobs where id=$1', [older])).rows).toEqual([
    { status: 'dead' },
  ]);
  expect(
    (
      await db.query('select reserve_email_finder($1,$2,$3,1) as name', [
        pending.id,
        pending.userId,
        older,
      ])
    ).rows,
  ).toEqual([{ name: null }]);
});
