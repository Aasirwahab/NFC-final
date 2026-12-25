import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, seedFixture, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);
afterAll(async () => {
  await db?.close();
});

async function lead(email: string | null = null, owner?: string) {
  const userId = owner ?? (await seedFixture(db, { cards: 0 })).userId;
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
  await db.query(
    "insert into email_finder_budget values ($1, (clock_timestamp() at time zone 'UTC')::date, 30)",
    [pending.userId],
  );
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

it('suppresses the rejected identity across leads for the same rep, even after deleting the lead', async () => {
  const first = await lead();
  const same = await lead(null, first.userId);
  const other = await lead();
  await first.enqueue();
  await same.enqueue();
  const job = await first.claim();
  const otherJob = await same.claim();
  await db.query("select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now())", [
    first.id,
    first.userId,
    job,
  ]);
  await db.query('select review_found_email($1,$2,$3,false)', [first.id, first.userId, job]);
  await db.query('delete from sessions where id=$1', [first.id]);
  const later = await lead(null, first.userId);
  expect(await later.enqueue()).toBe(false);
  expect(
    (
      await db.query('select reserve_email_finder($1,$2,$3,1) as name', [
        same.id,
        same.userId,
        otherJob,
      ])
    ).rows,
  ).toEqual([{ name: null }]);
  expect(
    (
      await db.query(
        "select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now()) as stored",
        [same.id, same.userId, otherJob],
      )
    ).rows,
  ).toEqual([{ stored: false }]);
  expect(await other.enqueue()).toBe(true);
  expect(
    (
      await db.query('select identity_hash from email_finder_suppressions where user_id=$1', [
        first.userId,
      ])
    ).rows,
  ).toEqual([{ identity_hash: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
  await db.query('delete from sessions where user_id=$1', [first.userId]);
  await db.query('delete from events where user_id=$1', [first.userId]);
  await db.query('delete from auth.users where id=$1', [first.userId]);
  expect(
    (await db.query('select 1 from email_finder_suppressions where user_id=$1', [first.userId]))
      .rows,
  ).toEqual([]);
});

it('clears stale suggestions through the service writer and denies authenticated session writes', async () => {
  const pending = await lead();
  expect(
    (
      await db.query(
        "select has_table_privilege('authenticated', 'public.sessions', 'UPDATE') as allowed",
      )
    ).rows,
  ).toEqual([{ allowed: false }]);
  await pending.enqueue();
  await db.transaction(async (tx) => {
    await tx.exec('set local role service_role');
    await tx.query("update sessions set prospect_name='Changed Name' where id=$1", [pending.id]);
  });
  expect(
    (await db.query('select 1 from lead_email_finder where session_id=$1', [pending.id])).rows,
  ).toEqual([]);
});

it('reuses the allowance for a retry on the same job and can enqueue again after a fault', async () => {
  const pending = await lead();
  await pending.enqueue();
  const job = await pending.claim();
  await db.query('select reserve_email_finder($1,$2,$3,1)', [pending.id, pending.userId, job]);
  await db.query('update jobs set attempts=2 where id=$1', [job]);
  await db.query('select reserve_email_finder($1,$2,$3,2)', [pending.id, pending.userId, job]);
  expect
    .soft(
      (await db.query('select calls from email_finder_budget where user_id=$1', [pending.userId]))
        .rows,
    )
    .toEqual([{ calls: 1 }]);
  await db.query("update jobs set status='dead' where id=$1", [job]);
  expect(await pending.enqueue()).toBe(true);
  const nextJob = (
    await db.query<{ id: string }>(
      "update jobs set status='running', attempts=1 where session_id=$1 and status='queued' returning id",
      [pending.id],
    )
  ).rows[0]!.id;
  await db.query('select reserve_email_finder($1,$2,$3,1)', [pending.id, pending.userId, nextJob]);
  expect(
    (await db.query('select calls from email_finder_budget where user_id=$1', [pending.userId]))
      .rows,
  ).toEqual([{ calls: 1 }]);
});

it('requires explicit stored profile confirmation and rechecks it before paid work', async () => {
  const pending = await lead();
  const link = 'https://www.linkedin.com/in/sarah-example';
  await db.query('update sessions set linkedin_url=$2 where id=$1', [pending.id, link]);
  await db.query(
    "insert into lead_profile(session_id,user_id,url,profile_name,status) values ($1,$2,$3,'Sarah Lee','done')",
    [pending.id, pending.userId, link],
  );
  const queue =
    "select enqueue_email_finder($1,$2,1,'Sarah Lee','https://acme.test','sarah lee','acme.test',true) as queued";
  const scope = [pending.id, pending.userId];
  expect((await db.query(queue, scope)).rows).toEqual([{ queued: false }]);
  await db.query('update lead_profile set finder_confirmation=$2 where session_id=$1', [
    pending.id,
    JSON.stringify(['Sarah Lee', 'https://acme.test', link]),
  ]);
  expect((await db.query(queue, scope)).rows).toEqual([{ queued: false }]);
  await db.query("update sessions set prospect_company='Acme' where id=$1", [pending.id]);
  await db.query('update lead_profile set finder_confirmation=$2 where session_id=$1', [
    pending.id,
    JSON.stringify(['Sarah Lee', 'Acme', 'https://acme.test', link]),
  ]);
  expect((await db.query(queue, scope)).rows).toEqual([{ queued: true }]);
  const job = await pending.claim();
  await db.query('select remove_lead_profile($1,$2)', scope);
  expect(
    (await db.query('select reserve_email_finder($1,$2,$3,1) as name', [...scope, job])).rows,
  ).toEqual([{ name: null }]);
  expect(
    (
      await db.query('select finder_confirmation from lead_profile where session_id=$1', [
        pending.id,
      ])
    ).rows,
  ).toEqual([{ finder_confirmation: null }]);
});

it.each(['queued', 'found', 'accepted', 'removed', 'independent'])(
  'invalidates profile-dependent finder state after profile removal or replacement (%s)',
  async (status) => {
    for (const change of [
      'select remove_lead_profile($1,$2)',
      "update lead_profile set url='https://www.linkedin.com/in/other-example' where session_id=$1 and user_id=$2",
      'delete from lead_profile where session_id=$1 and user_id=$2',
    ]) {
      const { id, userId, enqueue, claim } = await lead();
      const link = 'https://www.linkedin.com/in/sarah-example';
      await db.query('update sessions set linkedin_url=$2 where id=$1', [id, link]);
      await db.query(
        "insert into lead_profile(session_id,user_id,url,profile_name,status) values ($1,$2,$3,'Sarah Lee','done')",
        [id, userId, link],
      );
      await enqueue();
      const job = await claim();
      if (status !== 'queued') {
        await db.query("select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now())", [
          id,
          userId,
          job,
        ]);
        if (status === 'accepted' || status === 'removed')
          await db.query('select review_found_email($1,$2,$3,$4)', [
            id,
            userId,
            job,
            status === 'accepted',
          ]);
      }
      if (status !== 'independent')
        await db.query(
          'update lead_email_finder set requires_profile_confirmation=true where session_id=$1',
          [id],
        );
      await db.query(change, [id, userId]);
      expect(
        (await db.query('select status from lead_email_finder where session_id=$1', [id])).rows,
      ).toEqual(
        status === 'removed' ? [{ status }] : status === 'independent' ? [{ status: 'found' }] : [],
      );
      if (status === 'removed') expect(await enqueue()).toBe(false);
    }
  },
);

it('lets the rep confirm a different identity on the same lead after rejecting a suggestion', async () => {
  const pending = await lead();
  await pending.enqueue();
  const job = await pending.claim();
  const scope = [pending.id, pending.userId, job];
  await db.query("select finish_email_finder($1,$2,$3,1,'sarah.lee@acme.test',now())", scope);
  await db.query('select review_found_email($1,$2,$3,false)', scope);
  await db.query("update sessions set prospect_name='Sarah Day', details_revision=2 where id=$1", [
    pending.id,
  ]);
  expect(
    (
      await db.query(
        "select enqueue_email_finder($1,$2,2,'Sarah Day','https://acme.test','sarah day','acme.test') as queued",
        scope.slice(0, 2),
      )
    ).rows,
  ).toEqual([{ queued: true }]);
  const original = await lead(null, pending.userId);
  expect(await original.enqueue()).toBe(false);
});
