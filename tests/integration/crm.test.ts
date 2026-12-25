import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptTokens } from '@/lib/crm/crypto';
import { fakeHubSpot } from '@/lib/crm/fake';
import { hubspot } from '@/lib/crm/providers';
import { summarySchema, workSchema } from '@/lib/crm/types';
import { createCrmHandler } from '@/lib/crm/worker';
import { createBudget } from '@/lib/jobs/budget';
import { runNext } from '@/lib/jobs/runner';
import { createTestDb, seedFixture, type Fixture, type TestDb } from './harness';
import { pgliteJobStore } from './job-store';

let db: TestDb;
let rep: Fixture;
let fake: ReturnType<typeof fakeHubSpot>;
const secret = 'a-synthetic-crm-encryption-key-0123456789';
const provider = () => hubspot(fake.http, { id: 'test', secret: 'test' });

async function rpc(expression: string, values: unknown[] = []) {
  return (await db.query<{ result: unknown }>('select public.' + expression + ' as result', values))
    .rows[0]?.result;
}

async function connect(who = rep, account = '100') {
  const tokens = await provider().exchange('code-' + account, 'https://app.example/callback');
  await db.query(
    "insert into public.crm_oauth(user_id,nonce,expires_at,consumed) values ($1,'nonce',now()+interval '5 minutes',true) on conflict (user_id) do update set consumed = true",
    [who.userId],
  );
  expect(
    await rpc("crm_connect($1,'nonce',$2,$3)", [
      who.userId,
      account,
      encryptTokens(secret, who.userId, tokens),
    ]),
  ).toBe(true);
  return tokens;
}

async function meet(email: string | null = 'jules@example.com', reviewed = true, who = rep) {
  const id = crypto.randomUUID();
  await rpc("register_card($1,$2,$3,$4,'Rep',null)", [
    id,
    who.codes.pop(),
    who.eventId,
    who.userId,
  ]);
  await rpc('save_reviewed_session_details($1,$2,$3::jsonb,false)', [
    id,
    who.userId,
    JSON.stringify({
      prospect_name: 'Jules North',
      prospect_email: email,
      prospect_company: 'Example Works',
      prospect_phone: '+442079460095',
      capture_email_reviewed: reviewed,
      problems: ['<tag> & "topic"'],
      memorable_info: 'Private recap',
      custom_problems: 'Private typed text',
    }),
  ]);
  return id;
}

const summary = async (id?: string, who = rep) =>
  summarySchema.parse(
    id
      ? await rpc('crm_summary($1,$2)', [who.userId, id])
      : await rpc('crm_summary($1)', [who.userId]),
  );
const stage = () => rpc('crm_stage()');

async function run({ now, busy = false }: { now?: number; busy?: boolean } = {}) {
  return runNext({
    store: pgliteJobStore(db),
    worker: crypto.randomUUID(),
    budget: createBudget(120_000),
    random: () => 0.5,
    alert: () => {},
    handlers: {
      crm_sync: createCrmHandler({
        provider: provider(),
        secret,
        random: () => 0.5,
        now: now === undefined ? undefined : () => now,
        store: (job) => {
          const generation = (job.payload as { generation: string }).generation;
          const key = [job.id, job.locked_by, generation];
          return {
            async read() {
              const data = await rpc('crm_fence($1,$2,$3)', key);
              return data ? workSchema.parse(data) : null;
            },
            async progress(version, change) {
              return (
                (await rpc('crm_progress($1,$2,$3,$4,$5::jsonb)', [
                  ...key,
                  version,
                  JSON.stringify(change),
                ])) === true
              );
            },
            async refresh(cipher, send) {
              if (busy) return null;
              const tokens = await send();
              await db.query(
                'update public.crm_connections set token_cipher = $1 where user_id = $2 and generation = $3 and token_cipher = $4',
                [encryptTokens(secret, job.user_id!, tokens), job.user_id, generation, cipher],
              );
              return tokens;
            },
            async reconnect(cipher) {
              await db.query(
                "update public.crm_connections set status = 'reconnect' where user_id = $1 and generation = $2 and token_cipher = $3",
                [job.user_id, generation, cipher],
              );
            },
          };
        },
      }),
    },
  });
}

async function retry() {
  fake.intercept(undefined);
  await db.query(
    "update public.jobs set run_after = now() where type = 'crm_sync' and status = 'queued'",
  );
  return run();
}

async function request(id: string) {
  const { rows } = await db.query<{ result: { id: string; created_at: string } }>(
    "select to_jsonb(public.replace_prospect_request($1,'details','email','jules@example.com',null,'test',repeat('a',64),null)) as result",
    [id],
  );
  return rows[0]!.result;
}

async function bulkLeads(reps: number, firstRepLeads: number, leadsPerOtherRep = 1) {
  await db.query(
    `
    insert into auth.users(id, email)
    select ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
      'rep-' || n || '@example.com' from generate_series(1, $1::int) n
  `,
    [reps],
  );
  await db.exec(`
    insert into public.profiles(id, full_name)
      select id, 'Rep' from auth.users where email ~ '^rep-[0-9]+@';
    insert into public.events(user_id, name)
      select id, 'Benchmark' from auth.users where email ~ '^rep-[0-9]+@';
    insert into public.crm_connections(user_id, account_id, token_cipher)
      select id, '100', 'v1.synthetic' from auth.users where email ~ '^rep-[0-9]+@';
  `);
  await db.query(
    `
    insert into public.sessions(id, user_id, event_id, event_sequence_number, colour_tag,
      registered_by, details_completed_at, prospect_name, prospect_email, capture_email_reviewed)
    select (left(c.user_id::text,24) || lpad((right(c.user_id::text,12)::int * 10000 + n)::text,12,'0'))::uuid,
      c.user_id, e.id, n, 'Blue', 'Rep', now(), 'Fictional Lead', 'lead-' || n || '@example.com', true
    from public.crm_connections c join public.events e on e.user_id = c.user_id
    cross join lateral generate_series(1,
      case when right(c.user_id::text,12)::int = 1 then $1::int else $2::int end) n
  `,
    [firstRepLeads, leadsPerOtherRep],
  );
}

const is = (url: string, resource: string) => new URL(url).pathname.endsWith('/' + resource);
const note = () => [...fake.account().notes.values()][0]!;

beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.query('delete from auth.users');
  fake = fakeHubSpot();
  rep = await seedFixture(db);
});

describe('HubSpot jobs against Postgres and the fake HTTP edge', () => {
  it.each([false, true])(
    'preserves CRM on request replacement, equal timestamps: %s',
    async (equal) => {
      const id = await meet();
      await db.query(
        "update public.sessions set registered_at = now() - interval '1 day' where id = $1",
        [id],
      );
      await connect();
      const view = await summary();
      await rpc('crm_stage($1,$2)', [rep.userId, view.connection?.generation]);
      await rpc('crm_save_details($1,$2,$3,$4)', [rep.userId, id, 'Engineer', 'Send dates']);
      fake.intercept(async (call, send) => {
        if (call.method === 'POST' && is(call.url, 'notes')) fake.fail();
        return send();
      });
      expect((await run()).kind).toBe('yielded');
      if (equal) await db.exec('begin');
      const first = await request(id);
      const replacement = await request(id);
      if (equal) {
        expect(replacement.created_at).toBe(first.created_at);
        await db.exec('commit');
      }
      const lead = (await summary(id)).leads[0];
      expect(lead).toMatchObject({
        earlier: false,
        job_title: 'Engineer',
        next_step: 'Send dates',
      });
      expect(
        (await db.query('select earlier, contact_id, notes from public.crm_sync')).rows[0],
      ).toMatchObject({
        earlier: true,
        contact_id: expect.any(String),
        notes: { [id]: { contact: expect.any(String) } },
      });
      expect((await retry()).kind).toBe('yielded');
      expect(
        fake.calls.filter((call) => call.method === 'POST' && is(call.url, 'notes')),
      ).toHaveLength(1);
      // The request RPC must scrub even with staging disabled / without a connected worker.
      await db.query("update public.crm_connections set status = 'reconnect'");
      await db.exec('set role service_role');
      try {
        await rpc("withdraw_prospect_request($1,$2,repeat('a',64),null)", [id, replacement.id]);
      } finally {
        await db.exec('reset role');
      }
      expect((await db.query('select * from public.crm_sync')).rows).toEqual([]);
      expect((await db.query("select * from public.jobs where type = 'crm_sync'")).rows).toEqual(
        [],
      );
      expect(await stage()).toBe(0);
    },
  );

  it.each(['5xx', 'network', 'note_uncertain', 'credentials_busy'])(
    'settles repeated %s after one day and lets the rep retry or edit',
    async (failure) => {
      await connect();
      const id = await meet();
      const start = Date.now();
      const isBusy = failure === 'credentials_busy';
      const options = { busy: isBusy, now: start };
      if (failure === 'note_uncertain') {
        fake.intercept(async (call, send) => {
          if (call.method === 'POST' && is(call.url, 'notes')) fake.fail();
          return send();
        });
      } else {
        fake.intercept(async (call, send) => {
          if (call.method !== 'GET') return send();
          if (failure === 'network') fake.fail();
          return { status: isBusy ? 401 : 503, json: null, retryAfter: '1000000' };
        });
      }
      await stage();
      expect((await run(options)).kind).toBe('yielded');
      const due = () => db.exec("update public.jobs set run_after = now() where status = 'queued'");
      await due();
      expect((await run({ ...options, now: start + 23 * 3600_000 })).kind).toBe('yielded');
      await due();
      expect((await run({ ...options, now: start + 86_400_000 })).kind).toBe('succeeded');
      expect((await summary(id)).leads[0]?.state).toBe('no_answer');
      expect(await stage()).toBe(0);
      if (failure === 'note_uncertain') {
        await db.query(
          "update public.sessions set prospect_company = 'New company' where id = $1",
          [id],
        );
        expect(await stage()).toBe(1);
        expect((await run({ now: start + 86_400_001 })).kind).toBe('yielded');
        expect(
          fake.calls.filter((call) => call.method === 'POST' && is(call.url, 'notes')),
        ).toHaveLength(1);
      } else {
        expect(await rpc('crm_retry($1,$2)', [rep.userId, id])).toBe(true);
        expect(await stage()).toBe(1);
        expect((await retry()).kind).toBe('succeeded');
      }
    },
  );

  it('never restages a dead version but stages a changed lead', async () => {
    await connect();
    const id = await meet();
    expect(await stage()).toBe(1);
    await db.exec("update public.jobs set status = 'dead' where type = 'crm_sync'");
    expect(await stage()).toBe(0);
    await db.query("update public.sessions set prospect_company = 'Edited' where id = $1", [id]);
    expect(await stage()).toBe(1);
  });

  it('records the version actually attempted when a queued job picked up an edit', async () => {
    await connect();
    const id = await meet();
    await stage();
    await db.query("update public.sessions set prospect_company = 'Edited' where id = $1", [id]);
    await db.exec("update public.jobs set max_attempts = 1 where type = 'crm_sync'");
    fake.intercept(async () => {
      throw new Error('synthetic unexpected failure');
    });
    expect((await run()).kind).toBe('dead');
    expect((await summary(id)).leads[0]?.state).toBe('failed');
    expect(await stage()).toBe(0);
  });

  it('shares the 40 slots across reps and rotates through 50 reps', async () => {
    await bulkLeads(50, 60, 2);
    expect(await stage()).toBe(40);
    expect(
      (await db.query("select distinct user_id from public.jobs where type = 'crm_sync'")).rows,
    ).toHaveLength(40);
    expect(await stage()).toBe(40);
    expect(
      (await db.query("select distinct user_id from public.jobs where type = 'crm_sync'")).rows,
    ).toHaveLength(50);
  });

  it('benchmarks CRM with 2,000 leads and 50 connected reps', async () => {
    await bulkLeads(50, 2000);
    const start = performance.now();
    expect(await stage()).toBe(40);
    const stageMs = performance.now() - start;
    const heavy = '10000000-0000-4000-8000-000000000001';
    const summaryStart = performance.now();
    expect((await summary(undefined, { ...rep, userId: heavy })).needsEmail).toBe(0);
    const summaryMs = performance.now() - summaryStart;
    await db.exec(`
      insert into public.crm_sync (session_id, user_id, settled_version)
      select s.id, s.user_id, public.crm_version(public.crm_facts(s.user_id,s.id,c.connected_at,false))
      from public.sessions s join public.crm_connections c on c.user_id = s.user_id
      on conflict (session_id) do update set settled_version = excluded.settled_version;
      update public.jobs set status = 'succeeded' where type = 'crm_sync';
    `);
    const idleStart = performance.now();
    expect(await stage()).toBe(0);
    const idleMs = performance.now() - idleStart;
    console.info(
      'CRM load (2,049 leads, 50 reps): stage %d ms, summary %d ms, settled stage %d ms',
      Math.round(stageMs),
      Math.round(summaryMs),
      Math.round(idleMs),
    );
    expect(stageMs).toBeLessThan(1000);
  });

  it('reviews an email change after contact creation and before the first note pin', async () => {
    await connect();
    const id = await meet();
    fake.intercept(async (call, send) => {
      if (new URL(call.url).pathname.endsWith('/associations/notes')) {
        await db.query(
          "update public.sessions set prospect_email = 'changed@example.com' where id = $1",
          [id],
        );
        await db.query('update public.sessions set capture_email_reviewed = true where id = $1', [
          id,
        ]);
      }
      return send();
    });
    await stage();
    await run();
    expect(fake.account().notes.size).toBe(0);
    fake.intercept(undefined);
    expect(await stage()).toBe(1);
    await run();
    expect(fake.account().contacts.size).toBe(1);
    expect((await summary(id)).leads[0]?.state).toBe('record_changed');
  });

  it('reviews an email change after a lost contact-create response', async () => {
    await connect();
    const id = await meet();
    fake.intercept(async (call, send) => {
      const answer = await send();
      if (call.method === 'POST' && is(call.url, 'contacts')) fake.fail();
      return answer;
    });
    await stage();
    expect((await run()).kind).toBe('yielded');
    await db.query(
      "update public.sessions set prospect_email = 'changed@example.com' where id = $1",
      [id],
    );
    await db.query('update public.sessions set capture_email_reviewed = true where id = $1', [id]);
    expect((await retry()).kind).toBe('succeeded');
    expect(fake.account().contacts.size).toBe(1);
    expect((await summary(id)).leads[0]?.state).toBe('record_changed');
  });

  it('recovers when a competing credential refresh finishes', async () => {
    await connect();
    const id = await meet();
    fake.intercept(async (call, send) =>
      call.method === 'GET' ? { status: 401, json: null } : send(),
    );
    await stage();
    expect((await run({ busy: true })).kind).toBe('yielded');
    expect((await summary(id)).leads[0]?.state).toBe('waiting');
    expect((await retry()).kind).toBe('succeeded');
    expect((await summary(id)).leads[0]?.state).toBe('sent');
  });

  it('creates the contact and updates one escaped note through follow-up without private data', async () => {
    await connect();
    const id = await meet(' JULES@example.com ');
    await rpc('crm_save_details($1,$2,$3,$4)', [
      rep.userId,
      id,
      'Design lead',
      'Send <example> & dates',
    ]);
    expect(await stage()).toBe(1);
    expect((await run()).kind).toBe('succeeded');
    expect(fake.account().contacts.get('jules@example.com')?.properties).toMatchObject({
      firstname: 'Jules',
      lastname: 'North',
      jobtitle: 'Design lead',
      company: 'Example Works',
    });
    expect(note().properties.hs_note_body).toContain('Send &lt;example&gt; &amp; dates');
    expect(note().properties.hs_note_body).toContain('Follow-up: waiting');
    expect(note().properties.hs_note_body).not.toMatch(/Private|<example>/);
    const remoteId = note().id;
    await db.query('update public.sessions set followup_sent_at = now() where id = $1', [id]);
    await stage();
    await run();
    expect(note().id).toBe(remoteId);
    expect(note().properties.hs_note_body).toContain('Follow-up: sent');
    expect(await stage()).toBe(0);
    expect((await summary(id)).leads[0]?.state).toBe('sent');
    await db.query(
      "insert into public.autopilot_sends(session_id,user_id,kind,state,reason) values ($1,$2,'nudge','stopped','rep')",
      [id, rep.userId],
    );
    await stage();
    await run();
    expect(note().properties.hs_note_body).toContain('Follow-up: stopped');
  });

  it.each(['rep', 'webhook'])(
    'refreshes one settled note when %s marks booked first',
    async (first) => {
      await connect();
      const id = await meet();
      await stage();
      await run();
      const noteId = note().id;
      await request(id);
      expect(await stage()).toBe(1);
      await run();
      expect(note().properties.hs_note_body).toContain('Follow-up: replied');
      const mark = () => rpc('mark_session_booked($1,$2)', [id, rep.userId]);
      const webhook = () =>
        rpc("record_booking('fictional-booking', 'confirmed', $1, now(), null, null, null)", [id]);
      await (first === 'rep' ? mark() : webhook());
      expect(await stage()).toBe(1);
      await run();
      expect(note().properties.hs_note_body).toContain('Follow-up: booked');
      expect(note().id).toBe(noteId);
      await (first === 'rep' ? webhook() : mark());
      expect(await stage()).toBe(0);
      expect(fake.account().notes.size).toBe(1);
    },
  );

  it.each([false, true])(
    'fills blanks on an existing contact (create conflict: %s)',
    async (race) => {
      await connect();
      await meet();
      const seed = () =>
        fake.account().contacts.set('jules@example.com', {
          id: '991',
          properties: {
            firstname: 'Keep',
            lastname: '',
            company: 'Keep company',
            hubspot_owner_id: '212',
            lifecyclestage: 'lead',
          },
        });
      if (race)
        fake.intercept(async (request, send) => {
          if (request.method === 'POST' && is(request.url, 'contacts')) seed();
          return send();
        });
      else seed();
      await stage();
      await run();
      expect(fake.account().contacts.size).toBe(1);
      expect(fake.account().contacts.get('jules@example.com')?.properties).toMatchObject({
        firstname: 'Keep',
        lastname: 'North',
        company: 'Keep company',
        hubspot_owner_id: '212',
        lifecyclestage: 'lead',
      });
      expect(note().contact).toBe('991');
    },
  );

  it.each(['contacts', 'notes'])(
    'recovers a lost %s create response without another create',
    async (resource) => {
      await connect();
      await meet();
      fake.intercept(async (request, send) => {
        const result = await send();
        if (request.method === 'POST' && is(request.url, resource)) fake.fail();
        return result;
      });
      await stage();
      expect((await run()).kind).toBe('yielded');
      expect((await retry()).kind).toBe('succeeded');
      expect(fake.account().contacts.size).toBe(1);
      expect(fake.account().notes.size).toBe(1);
      expect(
        fake.calls.filter((call) => call.method === 'POST' && is(call.url, resource)),
      ).toHaveLength(1);
    },
  );

  it('waits when a committed note is not visible yet', async () => {
    await connect();
    const id = await meet();
    fake.intercept(async (request, send) => {
      if (request.method === 'POST' && is(request.url, 'notes')) fake.fail();
      return send();
    });
    await stage();
    await run();
    expect((await retry()).kind).toBe('yielded');
    expect((await summary(id)).leads[0]?.state).toBe('note_uncertain');
    expect(
      fake.calls.filter((call) => call.method === 'POST' && is(call.url, 'notes')),
    ).toHaveLength(1);
  });

  it('refreshes after a 401 and resumes the same job', async () => {
    await connect();
    await meet();
    let once = true;
    fake.intercept(async (request, send) => {
      if (request.method === 'GET' && once) {
        once = false;
        return { status: 401, json: null };
      }
      return send();
    });
    await stage();
    expect((await run()).kind).toBe('succeeded');
    expect(fake.calls.some((call) => call.body?.includes('grant_type=refresh_token'))).toBe(true);
    expect(fake.account().notes.size).toBe(1);
  });

  it('marks a refused refresh and resumes into the same account', async () => {
    const tokens = await connect();
    const id = await meet();
    await stage();
    await run();
    const firstId = note().id;
    await db.query('update public.sessions set followup_sent_at = now() where id = $1', [id]);
    fake.revoked.add(tokens.refresh);
    fake.intercept(async (request, send) =>
      request.method === 'GET' ? { status: 401, json: null } : send(),
    );
    await stage();
    await run();
    expect((await summary(id)).leads[0]?.state).toBe('reconnect');
    expect(await stage()).toBe(0);
    fake.intercept(undefined);
    await connect();
    await stage();
    await run();
    expect(note().id).toBe(firstId);
    expect(note().properties.hs_note_body).toContain('Follow-up: sent');
  });

  it.each([429, 503, 422])('handles a provider response of %s', async (status) => {
    await connect();
    const id = await meet();
    fake.intercept(async (request, send) =>
      request.method === 'GET' ? { status, json: null, retryAfter: '240' } : send(),
    );
    await stage();
    const result = await run();
    if (status === 422) {
      expect(result.kind).toBe('succeeded');
      expect((await summary(id)).leads[0]?.state).toBe('refused');
      expect(await stage()).toBe(0);
    } else {
      expect(result.kind).toBe('yielded');
      const wait = (
        await db.query<{ seconds: number }>(
          "select extract(epoch from run_after-now())::int seconds from public.jobs where type = 'crm_sync'",
        )
      ).rows[0]!.seconds;
      expect(wait).toBeGreaterThanOrEqual(status === 429 ? 239 : 59);
      expect((await retry()).kind).toBe('succeeded');
    }
  });

  it('coalesces edits and fences an old snapshot before any write', async () => {
    await connect();
    const id = await meet();
    expect(await stage()).toBe(1);
    expect(await stage()).toBe(0);
    fake.intercept(async (request, send) => {
      if (request.method === 'GET') {
        await db.query(
          "update public.sessions set prospect_company = 'Fresh company' where id = $1",
          [id],
        );
      }
      return send();
    });
    await run();
    expect(fake.account().contacts.size).toBe(0);
    fake.intercept(undefined);
    await stage();
    await run();
    expect(fake.account().contacts.get('jules@example.com')?.properties.company).toBe(
      'Fresh company',
    );
  });

  it('fences a different account and requires explicit earlier-person sending there', async () => {
    await connect();
    const id = await meet();
    await stage();
    await run();
    await db.query('update public.sessions set followup_sent_at = now() where id = $1', [id]);
    await stage();
    const newAccount = '200';
    await connect(rep, newAccount);
    expect(await stage()).toBe(0);
    const view = await summary();
    expect(view.earlier).toBe(1);
    await rpc('crm_stage($1,$2)', [rep.userId, view.connection?.generation]);
    await run();
    expect(fake.account(newAccount).notes.size).toBe(1);
    expect(fake.account().notes.size).toBe(1);
    expect([...fake.account(newAccount).notes.keys()]).not.toContain(note().id);
  });

  it.each(['disconnect', 'erase', 'withdraw'])(
    'stops before dispatch on %s mid-job',
    async (operation) => {
      await connect();
      const id = await meet();
      const generation = (await summary()).connection?.generation;
      if (operation === 'withdraw') {
        await db.query(
          "insert into public.prospect_requests(session_id,kind,channel,contact_value,consent_version,consent_at,requester_token_hash) values ($1,'details','email','jules@example.com','test',now(),repeat('a',64))",
          [id],
        );
      }
      fake.intercept(async (request, send) => {
        if (request.method === 'GET') {
          if (operation === 'disconnect') {
            const removed = await rpc('crm_disconnect($1,$2)', [rep.userId, generation]);
            expect(removed).toBeTruthy();
          } else if (operation === 'erase') {
            await rpc('delete_session($1,$2)', [id, rep.userId]);
          } else {
            await db.query(
              "update public.prospect_requests set status = 'withdrawn' where session_id = $1",
              [id],
            );
          }
        }
        return send();
      });
      await stage();
      await run();
      expect(fake.account().contacts.size).toBe(0);
      expect(
        (await db.query('select * from public.crm_sync where session_id = $1', [id])).rows,
      ).toEqual([]);
      expect(await stage()).toBe(0);
    },
  );

  it('leaves a contact that already left but writes no note after erasure', async () => {
    await connect();
    const id = await meet();
    fake.intercept(async (request, send) => {
      const answer = await send();
      if (request.method === 'POST' && is(request.url, 'contacts')) {
        await rpc('delete_session($1,$2)', [id, rep.userId]);
      }
      return answer;
    });
    await stage();
    await run();
    expect(fake.account().contacts.size).toBe(1);
    expect(fake.account().notes.size).toBe(0);
    expect((await summary(id)).copied).toBe(false);
  });

  it('waits for an email the person or rep gave and picks it up automatically', async () => {
    await connect();
    const missing = await meet(null);
    const guessed = await meet('guess@example.com', false);
    expect((await summary()).needsEmail).toBe(2);
    expect(await stage()).toBe(0);
    await db.query(
      "update public.sessions set prospect_submitted_email = 'given@example.com', prospect_consent_at = now() where id = $1",
      [missing],
    );
    expect(await stage()).toBe(1);
    await run();
    expect(fake.account().contacts.has('given@example.com')).toBe(true);
    expect(fake.account().contacts.has('guess@example.com')).toBe(false);
    expect((await summary(guessed)).leads[0]?.state).toBe('email');
  });

  it('counts a LinkedIn-only person with no name, and never sends HubSpot a blank name', async () => {
    await connect();
    const id = await meet(null);
    await db.query(
      "update public.sessions set prospect_name = null, linkedin_url = 'https://www.linkedin.com/in/made-up-person' where id = $1",
      [id],
    );
    const before = await summary();
    expect(before.needsEmail).toBe(1);
    expect(before.leads[0]).toMatchObject({ name: 'No name yet', state: 'email' });
    expect(await stage()).toBe(0);
    await db.query(
      "update public.sessions set prospect_submitted_email = 'nameless@example.com', prospect_consent_at = now() where id = $1",
      [id],
    );
    expect(await stage()).toBe(1);
    await run();
    const contact = fake.account().contacts.get('nameless@example.com');
    expect(contact).toBeDefined();
    expect(JSON.stringify(contact)).not.toContain('firstname');
  });

  it('syncs a later joined encounter without implicitly backfilling the old meeting', async () => {
    const id = await meet();
    await db.query(
      "update public.sessions set registered_at = now() - interval '1 day' where id = $1",
      [id],
    );
    await connect();
    await db.query(
      'insert into public.joined_lead_captures(source_id,session_id,save_id,captured_at,event_id,details) values (gen_random_uuid(),$1,gen_random_uuid(),clock_timestamp(),$2,$3)',
      [
        id,
        rep.eventId,
        JSON.stringify({ problems: ['Later topic'], memorable_info: 'Hidden text' }),
      ],
    );
    expect(await stage()).toBe(1);
    await run();
    expect(note().properties.hs_note_body).toContain('Later topic');
    expect(note().properties.hs_note_body).not.toContain('Hidden text');
    expect(fake.account().notes.size).toBe(1);
    const view = await summary();
    expect(view.earlier).toBe(1);
    await rpc('crm_stage($1,$2)', [rep.userId, view.connection?.generation]);
    await run();
    expect(fake.account().notes.size).toBe(2);
    expect((await summary()).sent).toBe(1);
  });

  it('revokes the token on disconnect and keeps only the local receipt and remote records', async () => {
    const tokens = await connect();
    const id = await meet();
    await stage();
    await run();
    const generation = (await summary()).connection?.generation;
    await rpc('crm_disconnect($1,$2)', [rep.userId, generation]);
    await provider().revoke(tokens);
    expect(fake.revoked.has(tokens.refresh)).toBe(true);
    expect(fake.calls.at(-1)?.url).toBe('https://api.hubspot.com/oauth/2026-09/token/revoke');
    expect((await summary(id)).copied).toBe(true);
    expect((await summary()).connection).toBeNull();
    expect(
      (await db.query('select * from public.crm_sync where session_id = $1', [id])).rows,
    ).toEqual([]);
    expect(fake.account().notes.size).toBe(1);
  });

  it('keeps another rep’s lead, token and backfill out of this account', async () => {
    const other = await seedFixture(db);
    const id = await meet('other@example.com', true, other);
    await connect();
    expect(await stage()).toBe(0);
    expect((await summary(id)).leads).toEqual([]);
    expect(await rpc('crm_save_details($1,$2,$3,$4)', [rep.userId, id, 'Title', 'Next'])).toBe(
      false,
    );
    await db.exec('set role authenticated');
    try {
      await expect(db.query('select token_cipher from public.crm_connections')).rejects.toThrow(
        /permission denied/,
      );
      await expect(rpc('crm_summary($1)', [other.userId])).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('reset role');
    }
  });

  it('consumes OAuth state once and only for the intended rep', async () => {
    const other = await seedFixture(db);
    await db.query(
      "insert into public.crm_oauth(user_id,nonce,expires_at) values ($1,'once',now()+interval '5 minutes')",
      [rep.userId],
    );
    expect(await rpc("crm_consume_state($1,'once')", [other.userId])).toBe(false);
    expect(await rpc("crm_consume_state($1,'once')", [rep.userId])).toBe(true);
    expect(await rpc("crm_consume_state($1,'once')", [rep.userId])).toBe(false);
    await db.query(
      "update public.crm_oauth set consumed = false, expires_at = now()-interval '1 second' where user_id = $1",
      [rep.userId],
    );
    expect(await rpc("crm_consume_state($1,'once')", [rep.userId])).toBe(false);
  });
});
