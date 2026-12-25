import { CALLBACK_CONSENT_VERSION } from '@/lib/landing/capture-view';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutopilotPlanHandler, createAutopilotSendHandler } from '@/lib/autopilot/handlers';
import { planSend, sendOne, SENDING_STALE_MS, type EngineDeps } from '@/lib/autopilot/engine';
import { batchPreview, reviewBatch } from '@/lib/autopilot/batch';
import { approveBatch, repAction } from '@/lib/autopilot/service';
import { sortSends } from '@/lib/autopilot/view';
import { autopilotStore } from '@/lib/autopilot/store';
import type { SendKind, SendRow } from '@/lib/autopilot/types';
import { createBudget } from '@/lib/jobs/budget';
import { runNext } from '@/lib/jobs/runner';
import type { Handlers } from '@/lib/jobs/types';
import { readOptOutToken } from '@/lib/mailbox/crypto';
import { newOutbox, openFakeMailbox, type FakeOutbox } from '@/lib/mailbox/fake';
import { createTestDb, seedFixture, type Fixture, type TestDb } from './harness';
import { pgliteJobStore } from './job-store';

/**
 * Autopilot against the real SQL: the production engine, handlers, job runner and store, with only
 * the transport and the mailbox replaced. Made-up people. Nothing is ever sent.
 *
 * PGlite has one connection, so "two workers" here interleave between statements; they do not hold
 * two transactions open at once. The locks themselves are the ones every other writer uses.
 */
const { checkRecipientDomain, kickWorkers } = vi.hoisted(() => ({
  checkRecipientDomain: vi.fn(),
  kickWorkers: vi.fn(async () => undefined),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (run: () => void) => run(),
}));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers }));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/mailbox/worker', () => ({ checkRecipientDomain }));
vi.mock('@/lib/autopilot/deps', () => ({ autopilotDeps: () => makeDeps(), autopilotRpc: rpc }));
vi.mock('@/lib/autopilot/view', async (original) => ({
  ...(await original<typeof import('@/lib/autopilot/view')>()),
  getAutopilotSettings: async (userId: string) =>
    one(
      'select approved_count as "approvedCount" from public.autopilot_settings where user_id = $1',
      [userId],
    ),
}));

const secret = 'a-made-up-key-for-tests-only-0123456789';
const fakeVars = { NODE_ENV: 'test', AUTOPILOT_FAKE_MAILBOX: true };

let db: TestDb;
let rep: Fixture;
let other: Fixture;
let outbox: FakeOutbox;
let skew = 0;
let seesReplies = false;
let signedOut = false;

async function rpc(name: string, args: Record<string, unknown>) {
  const names = Object.keys(args);
  const { rows } = await db.query<{ r: unknown }>(
    `select public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`,
    Object.values(args),
  );
  return rows[0]!.r;
}
const one = async <T>(sql: string, args: unknown[] = []) =>
  (await db.query<T>(sql, args)).rows[0] as T;

const store = autopilotStore({
  rpc,
  readSend: async (id, userId) =>
    (
      await one<{ j: SendRow } | undefined>(
        'select to_jsonb(s) as j from public.autopilot_sends s where id = $1 and user_id = $2',
        [id, userId],
      )
    )?.j ?? null,
  mailboxLost: async (userId, connectionId) => {
    await db.query(
      `update public.mailbox_connections set status = 'disconnected' where user_id = $1 and connection_id = $2`,
      [userId, connectionId],
    );
  },
});

const connection = (userId: string) =>
  one<{ address: string; connectionId: string }>(
    'select address, connection_id as "connectionId" from public.mailbox_connections where user_id = $1',
    [userId],
  );

const makeDeps = (patch: Partial<EngineDeps> = {}): EngineDeps => ({
  store,
  checkDomain: async () => 'accepts',
  openMailbox: async (userId) => {
    const row = await connection(userId);
    return row && !signedOut
      ? {
          ...openFakeMailbox(row.address, fakeVars, outbox, seesReplies),
          connectionId: row.connectionId,
        }
      : null;
  },
  secret,
  appUrl: 'https://app.example',
  now: () => Date.now() + skew,
  log: () => {},
  ...patch,
});

async function connect(userId: string, approved = 3) {
  await rpc('autopilot_save_settings', {
    p_user_id: userId,
    p_enabled: true,
    p_send_minute: null,
    p_paused: null,
  });
  await db.query(
    `update public.autopilot_settings set approved_count = $2, enabled_at = now() - interval '1 day', paused_at = null where user_id = $1`,
    [userId, approved],
  );
  await db.query(
    `insert into public.mailbox_connections(user_id, provider, address) values ($1, 'fake', $2)
     on conflict (user_id) do update set status = 'connected'`,
    [userId, `rep-${userId.slice(0, 8)}@examplefleet.co.uk`],
  );
}

let nextPerson = 0;
/** Someone met, with details saved the way the app saves them. */
async function meet(who: Fixture = rep, details: Record<string, unknown> = {}) {
  const id = crypto.randomUUID();
  await db.query("select public.register_card($1, $2, $3, $4, 'Rep', null)", [
    id,
    who.codes.pop(),
    who.eventId,
    who.userId,
  ]);
  await saveDetails(id, who.userId, details);
  return id;
}
async function saveDetails(id: string, userId: string, details: Record<string, unknown> = {}) {
  await db.query('select public.save_session_details($1, $2, $3::jsonb, false)', [
    id,
    userId,
    JSON.stringify({
      prospect_name: 'Tom Smith',
      prospect_company: 'BuildRite Plant Ltd',
      prospect_email: `tom.smith${++nextPerson}@buildrite.co.uk`,
      problems: ['Idle machine tracking'],
      ...details,
    }),
  ]);
}
const rawPlan = (
  sessionId: string,
  kind: SendKind = 'first',
  userId = rep.userId,
  deps = makeDeps(),
) => planSend(deps, { sessionId, userId, kind });
const row = (sessionId: string, kind: SendKind = 'first') =>
  one<SendRow>('select * from public.autopilot_sends where session_id = $1 and kind = $2', [
    sessionId,
    kind,
  ]);
const dueNow = (sessionId: string, kind: SendKind = 'first') =>
  db.query(
    `update public.autopilot_sends set due_at = now() - interval '1 minute' where session_id = $1 and kind = $2`,
    [sessionId, kind],
  );
async function send(
  sessionId: string,
  kind: SendKind = 'first',
  deps = makeDeps(),
  lastTry = false,
) {
  const r = await row(sessionId, kind);
  return sendOne(deps, { sendId: r.id, userId: r.user_id, version: r.version, lastTry });
}
const act = (
  sessionId: string,
  action: string,
  extra: Record<string, unknown> = {},
  userId = rep.userId,
) =>
  rpc('autopilot_rep_action', {
    p_session_id: sessionId,
    p_user_id: userId,
    p_kind: 'first',
    p_action: action,
    ...extra,
  });
// Most cases start after the rep has confirmed the saved address. Exercise that same action here.
const plan = async (
  sessionId: string,
  kind: SendKind = 'first',
  userId = rep.userId,
  deps = makeDeps(),
) => {
  const result = await rawPlan(sessionId, kind, userId, deps);
  if (result.kind !== 'saved' || result.state !== 'held') return result;
  const send = await row(sessionId, kind);
  if (send.reason !== 'unconfirmed_address') return result;
  expect(await act(sessionId, 'clear', { p_kind: kind, p_version: send.version }, userId)).toBe(
    'ok',
  );
  return rawPlan(sessionId, kind, userId, deps);
};
const mails = () => outbox.calls.length;
const pastPacingWindow = () =>
  db.query(
    "update public.autopilot_dispatches set finished_at = clock_timestamp() - interval '46 seconds' where finished_at is not null",
  );
async function sentFirst(details: Record<string, unknown> = {}) {
  const id = await meet(rep, details);
  await plan(id);
  await dueNow(id);
  expect(await send(id)).toEqual({ kind: 'done', result: 'sent' });
  await pastPacingWindow();
  return id;
}
/** The first message went three days ago. */
const threeDaysOn = (id: string) =>
  db.query(
    `update public.autopilot_sends set sent_at = sent_at - interval '3 days', sending_at = sending_at - interval '3 days' where session_id = $1 and kind = 'first'`,
    [id],
  );

beforeAll(async () => {
  // PGlite and the worker share the same clock. A run on a weekend is still repeatable.
  vi.setSystemTime(new Date('2026-12-21T10:00:00Z'));
  db = await createTestDb();
  rep = await seedFixture(db, { cards: 160 });
  other = await seedFixture(db, { cards: 10 });
  await connect(rep.userId);
  await connect(other.userId);
});
afterAll(async () => {
  await db?.close();
  vi.useRealTimers();
});
beforeEach(async () => {
  kickWorkers.mockClear();
  checkRecipientDomain.mockReset().mockResolvedValue('accepts');
  outbox = newOutbox();
  skew = 0;
  seesReplies = false;
  signedOut = false;
  await connect(rep.userId);
  await db.query('delete from public.autopilot_dispatches');
  await db.query(
    "update public.autopilot_sends set due_at = now() + interval '1 day' where state = 'planned' and due_at <= now()",
  );
  await db.query(
    'update public.autopilot_settings set bounce_epoch = bounce_epoch + 1, bounce_paused = false',
  );
});

describe('planning', () => {
  it('uses a finder address only between acceptance and removal, including at dispatch', async () => {
    const email = 'tom.smith@finder-example.test';
    const website = 'https://finder-example.test';
    const id = await meet(rep, { prospect_email: null, prospect_website: website });
    const { details_revision: revision } = await one<{ details_revision: number }>(
      'select details_revision from sessions where id=$1',
      [id],
    );
    expect(
      await one(
        "select enqueue_email_finder($1,$2,$3,'Tom Smith',$4,'tom smith','finder-example.test') as queued",
        [id, rep.userId, revision, website],
      ),
    ).toEqual({ queued: true });
    const { id: job } = await one<{ id: string }>(
      "update jobs set status='running', attempts=1 where session_id=$1 and type='email_finder' returning id",
      [id],
    );
    const scope = [id, rep.userId, job];
    await db.query('select finish_email_finder($1,$2,$3,1,$4,now())', [...scope, email]);
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_email', to_email: null });
    await db.query('select review_found_email($1,$2,$3,true)', scope);
    await plan(id);
    expect(await row(id)).toMatchObject({ state: 'planned', to_email: email });
    await dueNow(id);
    const deps = makeDeps({
      store: {
        ...store,
        claim: async (args) => {
          if (args.dispatch) await db.query('select review_found_email($1,$2,$3,false)', scope);
          return store.claim(args);
        },
      },
    });
    await send(id, 'first', deps);
    expect(mails()).toBe(0);
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_email', to_email: null });
  });

  it('plans on save for an address the person gave themselves', async () => {
    const id = await meet();
    await db.query(
      'update public.sessions set prospect_submitted_email = prospect_email, prospect_consent_at = now() where id = $1',
      [id],
    );
    const jobs = await db.query(
      `select type, session_id from public.jobs where payload->>'session_id' = $1`,
      [id],
    );
    expect(jobs.rows).toContainEqual({ type: 'autopilot_plan', session_id: null });
    expect(await plan(id)).toEqual({ kind: 'saved', state: 'planned' });
    const r = await row(id);
    expect(r.state).toBe('planned');
    expect(Date.parse(r.due_at as unknown as string) - Date.now()).toBeGreaterThanOrEqual(
      2 * 3_600_000 - 5000,
    );
    expect(r.body).toContain('Hi Tom,');
    // Planned again with nothing new: the same row, version and time.
    expect(await plan(id)).toEqual({ kind: 'unchanged' });
    expect((await row(id)).version).toBe(r.version);
    // Exactly one job for this version.
    const send = await db.query(`select payload from public.jobs where payload->>'send_id' = $1`, [
      r.id,
    ]);
    expect(send.rows).toEqual([{ payload: { send_id: r.id, version: r.version } }]);
  });

  it.each([
    ['tom.smith@buildrite.test', null],
    ['tom.smith@gmail.com', 'tom.alternate@buildrite.test'],
  ])(
    'plans and claims the response to a callback using %s, with first-three approval',
    async (email, savedEmail) => {
      await connect(rep.userId, 0);
      const id = await meet(rep, { prospect_email: savedEmail });
      await rawPlan(id);
      expect(await row(id)).toMatchObject({
        state: 'held',
        reason: savedEmail ? 'unconfirmed_address' : 'no_email',
      });
      const code = await store.ensurePage(id, rep.userId);
      const visitProof = 'c'.repeat(64);
      await db.query('update sessions set prospect_visit_token_hash = $2 where id = $1', [
        id,
        visitProof,
      ]);
      const save = (answerHash: string, address: string, visitHash?: string) =>
        rpc('save_page_contact', {
          p_code: code,
          p_user_id: rep.userId,
          p_session_id: id,
          p_answer_token_hash: answerHash,
          p_visit_token_hash: visitHash ?? null,
          p_requester_token_hash: null,
          p_screen: false,
          p_contact_value: address,
          p_consent_version: CALLBACK_CONSENT_VERSION,
          p_notify: false,
          p_kind: null,
          p_channel: 'email',
          p_best_time: null,
          p_separate: null,
        });
      expect(await save('a'.repeat(64), email, visitProof)).toMatchObject({ status: 'saved' });
      expect(await save('b'.repeat(64), 'visitor@other.test')).toMatchObject({
        status: 'separate',
      });
      expect(
        await one('select prospect_email, prospect_submitted_email from sessions where id=$1', [
          id,
        ]),
      ).toEqual({ prospect_email: savedEmail, prospect_submitted_email: email });
      await rawPlan(id);
      const pending = await row(id);
      expect(pending).toMatchObject({ state: 'held', reason: 'needs_approval', to_email: email });
      expect(batchPreview((await store.facts(id, rep.userId, 'first'))!, makeDeps())).toMatchObject(
        { email },
      );
      expect(await act(id, 'approve', { p_version: pending.version })).toBe('ok');
      await rawPlan(id);
      expect(await row(id)).toMatchObject({ state: 'planned', to_email: email, cleared: [] });
      await dueNow(id);
      expect(await send(id)).toEqual({ kind: 'done', result: 'sent' });
      expect(mails()).toBe(1);
      expect(await rawPlan(id, 'nudge')).toEqual({ kind: 'none' });

      // Even an old nudge row cannot claim the callback address.
      const facts = (await store.facts(id, rep.userId, 'nudge'))!;
      const { address, connectionId } = await connection(rep.userId);
      await store.savePlan({
        sessionId: id,
        userId: rep.userId,
        kind: 'nudge',
        expectedVersion: null,
        detailsRevision: facts.session.details_revision,
        state: 'planned',
        reason: null,
        dueAt: new Date(Date.now() - 60_000).toISOString(),
        subject: 'Reminder',
        body: 'Checking in',
        to: email,
        sourceKey: facts.first!.source_key,
        keepText: false,
        keepApproval: false,
      });
      const nudge = await row(id, 'nudge');
      expect(
        await store.claim({
          sendId: nudge.id,
          userId: rep.userId,
          version: nudge.version,
          detailsRevision: facts.session.details_revision,
          to: email,
          from: address,
          connectionId,
          attemptId: crypto.randomUUID(),
          snapshot: facts.send_snapshot,
        }),
      ).toBe('closed');
    },
  );

  it('does not use an offer copy as permission at reservation or dispatch, even after a phone-only edit', async () => {
    // The planning suite retains earlier sends for duplicate-recipient checks.
    const email = 'tom.smith.copyonly@gmail.com';
    const id = await meet(rep, { prospect_email: email });
    await db.query(
      'update sessions set prospect_submitted_email=prospect_email, prospect_consent_at=now() where id=$1',
      [id],
    );
    await rawPlan(id);
    await dueNow(id);
    const sendRow = await row(id);
    expect(sendRow).toMatchObject({ state: 'planned', to_email: email });
    const { address, connectionId } = await connection(rep.userId);
    const facts = (await store.facts(id, rep.userId, 'first'))!;
    const claim = {
      sendId: sendRow.id,
      userId: rep.userId,
      version: sendRow.version,
      detailsRevision: facts.session.details_revision,
      to: email,
      from: address,
      connectionId,
      attemptId: crypto.randomUUID(),
      snapshot: facts.send_snapshot,
    };
    expect(await store.claim(claim)).toBe('claimed');
    await db.query(
      `insert into session_events(session_id,type,occurred_at,meta)
      select id,'contact_captured',prospect_consent_at,'{"consent_version":"offer-copy-2026-12-24","source":"prospect_page","email_supplied":true}'::jsonb from sessions where id=$1`,
      [id],
    );
    expect(await store.claim({ ...claim, dispatch: true })).toBe('changed');
    await store.finish(sendRow.id, rep.userId, claim.attemptId, 'not_sent');
    await db.query(
      `with updated as (
      update sessions set prospect_submitted_phone='+447700900123', prospect_consent_at=now() where id=$1 returning id,prospect_consent_at)
      insert into session_events(session_id,type,occurred_at,meta)
      select id,'contact_captured',prospect_consent_at,'{"consent_version":"other","email_supplied":false}'::jsonb from updated`,
      [id],
    );
    const fresh = (await store.facts(id, rep.userId, 'first'))!;
    expect(fresh.session).toMatchObject({ email_copy_only: true, prospect_consent_at: null });
    expect(await store.claim({ ...claim, snapshot: fresh.send_snapshot })).toBe('changed');
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'personal_address' });
    expect(mails()).toBe(0);
  });

  it('replans an old Christmas slot before attempting to send', async () => {
    const id = await meet();
    await plan(id);
    const now = Date.parse('2026-12-25T09:05:00Z');
    await db.query(
      "update autopilot_sends set due_at = '2026-12-25T09:00:00Z' where session_id=$1",
      [id],
    );
    expect(await send(id, 'first', makeDeps({ now: () => now }))).toEqual({
      kind: 'done',
      result: 'send_day',
    });
    expect(mails()).toBe(0);
    expect(new Date((await row(id)).due_at!).toISOString()).toBe('2026-12-28T09:00:00.000Z');
  });

  it('won’t dispatch a reservation across a holiday boundary in the rep’s zone', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const before = new Date(Date.now());
    try {
      const deps = makeDeps({
        store: {
          ...store,
          claim: async (args) => {
            const claimed = await store.claim(args);
            if (!args.dispatch) vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
            return claimed;
          },
        },
      });
      expect(await send(id, 'first', deps)).toEqual({ kind: 'done', result: 'send_day' });
      expect(mails()).toBe(0);
      expect(new Date((await row(id)).due_at!).toISOString()).toBe('2026-12-28T09:00:00.000Z');
    } finally {
      vi.setSystemTime(before);
    }
  });

  it('replans a first message when consent alone is withdrawn', async () => {
    const id = await meet();
    await db.query(
      'update public.sessions set prospect_submitted_email = prospect_email, prospect_consent_at = now() where id = $1',
      [id],
    );
    await rawPlan(id);
    expect((await row(id)).state).toBe('planned');
    await db.query(
      "delete from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1",
      [id],
    );

    await db.query('update public.sessions set prospect_consent_at = null where id = $1', [id]);

    expect(
      await one<{ kind: string }>(
        "select payload->>'kind' as kind from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1",
        [id],
      ),
    ).toEqual({ kind: 'first' });
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'unconfirmed_address' });
  });

  it('never touches people met before it was switched on, or a rep without it', async () => {
    const id = await meet();
    await db.query(
      `update public.sessions set registered_at = now() - interval '2 days' where id = $1`,
      [id],
    );
    expect(await plan(id)).toEqual({ kind: 'none' });
    const off = await seedFixture(db, { cards: 1 });
    const theirs = await meet(off);
    const jobs = await db.query(`select 1 from public.jobs where payload->>'session_id' = $1`, [
      theirs,
    ]);
    expect(jobs.rows).toEqual([]);
    expect(await plan(theirs, 'first', off.userId)).toEqual({ kind: 'none' });
  });

  it('waits for the page, then goes ahead without it', async () => {
    const id = await meet();
    await db.query(`update public.sessions set enrichment_status = 'processing' where id = $1`, [
      id,
    ]);
    const deps = makeDeps();
    expect(
      await planSend(deps, { sessionId: id, userId: rep.userId, kind: 'first', waitForPage: true }),
    ).toEqual({ kind: 'wait' });
    expect(await plan(id)).toMatchObject({ kind: 'saved' });
  });

  it('holds with a reason, and plans once the rep has fixed it', async () => {
    // A lead without a card may be saved before there is anything to talk about.
    const id = crypto.randomUUID();
    await db.query('select public.create_rep_lead($1, $2)', [id, rep.userId]);
    await saveDetails(id, rep.userId, { problems: [], prospect_email: 'tom.smith@example.org' });
    await plan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_topic' });
    await saveDetails(id, rep.userId, { prospect_email: 'tom.smith@example.org' });
    await plan(id);
    let r = await row(id);
    expect(r).toMatchObject({ state: 'held', reason: 'unknown_address' });
    expect(await act(id, 'clear', { p_version: r.version })).toBe('ok');
    await plan(id);
    r = await row(id);
    expect(r).toMatchObject({
      state: 'planned',
      reason: null,
      cleared: ['unknown_address', 'unconfirmed_address'],
    });
    // What was settled was about that address only.
    await saveDetails(id, rep.userId, { prospect_email: 'tom.smith@another.example' });
    await plan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'unknown_address', cleared: [] });
  });

  it('a name the rep confirmed says nothing about the next name', async () => {
    const id = await meet(rep, { prospect_email: 'info@buildrite.co.uk' });
    await plan(id);
    let r = await row(id);
    expect(r.reason).toBe('doubtful_name');
    await act(id, 'clear', { p_version: r.version });
    await plan(id);
    expect((await row(id)).state).toBe('planned');
    await saveDetails(id, rep.userId, {
      prospect_name: 'Unknown',
      prospect_email: 'info@buildrite.co.uk',
    });
    await plan(id);
    r = await row(id);
    expect(r).toMatchObject({ state: 'held', reason: 'doubtful_name' });
  });

  it('writes to one address once, even as two leads', async () => {
    const email = 'tom.twice@buildrite.co.uk';
    await sentFirst({ prospect_email: email });
    const again = await meet(rep, { prospect_email: 'Tom.Twice@buildrite.co.uk' });
    await plan(again);
    expect(await row(again)).toMatchObject({ state: 'held', reason: 'earlier_contact' });
  });

  it('two leads with one address, planned together: the claim lets only one go', async () => {
    const email = 'tom.pair@buildrite.co.uk';
    const [a, b] = [
      await meet(rep, { prospect_email: email }),
      await meet(rep, { prospect_email: email }),
    ];
    await plan(a);
    await plan(b);
    await dueNow(a);
    await dueNow(b);
    await Promise.all([send(a), send(b)]);
    expect(mails()).toBe(1);
  });
});

it.each([
  ['open', 'not_sent'],
  ['done', 'mailbox'],
  ['open', 'refused'],
  ['done', 'unsure'],
] as const)(
  'stops the send when a %s request arrives before the %s result',
  async (status, outcome) => {
    const id = await meet();
    await plan(id);
    const attempt = crypto.randomUUID();
    await db.query(
      "update autopilot_sends set state='sending', sending_at=now(), dispatched_at=now(), attempt_id=$2 where session_id=$1",
      [id, attempt],
    );
    await db.query(
      `insert into prospect_requests(session_id, kind, channel, contact_value, consent_version, requester_token_hash, status, done_at)
     values ($1, 'details', 'email', 'tom@example.test', 'v1', repeat('a',64), $2, case when $2='done' then now() end)`,
      [id, status],
    );
    await db.query(
      "insert into autopilot_sends(session_id,user_id,kind,state,reason) values ($1,$2,'nudge','held','reply_unknown')",
      [id, rep.userId],
    );
    expect(await store.finish((await row(id)).id, rep.userId, attempt, outcome)).toBe(true);
    expect(await row(id)).toMatchObject(
      outcome === 'unsure'
        ? { state: 'failed', reason: 'unsure' }
        : { state: 'stopped', reason: 'closed' },
    );
    expect(await row(id, 'nudge')).toMatchObject({ state: 'stopped', reason: 'closed' });
  },
);

describe('sending', () => {
  it.each(['a booking', 'an erasure request'])(
    'records a first send completed after %s without queueing a nudge',
    async (closedBy) => {
      const id = await meet();
      await plan(id);
      await dueNow(id);
      const deps = makeDeps();
      await send(
        id,
        'first',
        makeDeps({
          openMailbox: async (userId) => {
            const box = (await deps.openMailbox(userId))!;
            return {
              ...box,
              send: async (message, key) => {
                await db.query(
                  closedBy === 'a booking'
                    ? 'select public.mark_session_booked($1, $2)'
                    : "select public.prospect_remove_session($1, $2, 'first_visit')",
                  [id, rep.userId],
                );
                return box.send(message, key);
              },
            };
          },
        }),
      );
      expect((await row(id)).state).toBe('sent');
      expect(
        await one(
          "select type from public.session_events where session_id = $1 and type = 'followup_sent'",
          [id],
        ),
      ).toEqual({ type: 'followup_sent' });
      expect(
        await one(
          "select 1 from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1 and payload->>'kind' = 'nudge'",
          [id],
        ),
      ).toBeUndefined();
    },
  );

  it('sends once, from the rep, and marks the lead followed up', async () => {
    const id = await sentFirst({ prospect_email: 'tom.once@buildrite.co.uk' });
    const r = await row(id);
    const mail = outbox.sent.get(r.idempotency_key)!;
    expect(mail.to).toBe('tom.once@buildrite.co.uk');
    expect(mail.from.address).toBe(`rep-${rep.userId.slice(0, 8)}@examplefleet.co.uk`);
    const s = await one<{ followup_sent_at: string | null }>(
      'select followup_sent_at from public.sessions where id = $1',
      [id],
    );
    expect(s.followup_sent_at).not.toBeNull();
    // Nothing about it can send again: not the same job, not a new plan.
    expect(await send(id)).toMatchObject({ kind: 'done' });
    expect(await plan(id)).toEqual({ kind: 'none' });
    expect(mails()).toBe(1);
  });

  it('recovers a dead final attempt independently of the send job', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const sendId = (await row(id)).id;
    await db.query(
      `update jobs set status='running', attempts=max_attempts, locked_by='last-worker',
       locked_at=now()-interval '12 minutes' where payload->>'send_id'=$1`,
      [sendId],
    );
    const dying = makeDeps({
      store: { ...store, finish: async () => Promise.reject(new Error('process killed')) },
    });
    await expect(send(id, 'first', dying, true)).rejects.toThrow('process killed');
    await db.query('select * from public.reap_jobs(600)');
    expect(await one("select status from jobs where payload->>'send_id'=$1", [sendId])).toEqual({
      status: 'dead',
    });
    expect(await rpc('autopilot_recover_stale', {})).toBe(0);
    await db.query(
      "update autopilot_sends set sending_at=now()-interval '11 minutes' where id=$1",
      [sendId],
    );
    expect(await rpc('autopilot_recover_stale', {})).toBe(1);
    expect(await rpc('autopilot_recover_stale', {})).toBe(0);
    expect(await row(id)).toMatchObject({ state: 'failed', reason: 'unsure' });
    expect(mails()).toBe(1);
  });

  it('a crash after sending but before saving never sends twice', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    // The message leaves; the process dies before anything is written down.
    const dying = makeDeps({
      store: { ...store, finish: async () => Promise.reject(new Error('process killed')) },
    });
    await expect(send(id, 'first', dying)).rejects.toThrow('process killed');
    expect(mails()).toBe(1);
    expect((await row(id)).state).toBe('sending');
    // The job is handed to another worker at once, and again later.
    expect(await send(id)).toMatchObject({ kind: 'wait' });
    skew = SENDING_STALE_MS + 1000;
    expect(await send(id)).toEqual({ kind: 'done', result: 'unsure' });
    expect(await send(id)).toMatchObject({ kind: 'done' });
    expect(await plan(id)).toEqual({ kind: 'none' });
    expect(mails()).toBe(1);
    // The rep looks in Sent and says so. That sends nothing either.
    const r = await row(id);
    expect(r).toMatchObject({ state: 'failed', reason: 'unsure' });
    expect(await act(id, 'retry', { p_version: r.version })).toBe('invalid');
    expect(await act(id, 'mark_sent', { p_version: r.version })).toBe('ok');
    expect((await row(id)).state).toBe('sent');
    expect(mails()).toBe(1);
  });

  it('records Mark sent after a callback request without queueing a nudge', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const deps = makeDeps();
    outbox.next.push({ status: 'unsure' });
    await send(
      id,
      'first',
      makeDeps({
        openMailbox: async (userId) => {
          const box = (await deps.openMailbox(userId))!;
          return {
            ...box,
            send: async (message, key) => {
              await db.query(
                `insert into public.prospect_requests(session_id, kind, channel, contact_value, consent_version, consent_at, requester_token_hash)
                 values ($1, 'details', 'email', 'tom.callback@buildrite.co.uk', 'v1', now(), repeat('a', 64))`,
                [id],
              );
              return box.send(message, key);
            },
          };
        },
      }),
    );
    const first = await row(id);
    expect(first).toMatchObject({ state: 'failed', reason: 'unsure' });
    expect(await act(id, 'mark_sent', { p_version: first.version })).toBe('ok');
    expect((await row(id)).state).toBe('sent');
    expect(
      await one(
        "select 1 from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1 and payload->>'kind' = 'nudge'",
        [id],
      ),
    ).toBeUndefined();
  });

  it('still guards against a duplicate lead after Stop on an uncertain delivery', async () => {
    const email = 'tom.uncertain@buildrite.co.uk';
    const id = await meet(rep, { prospect_email: email });
    await plan(id);
    await dueNow(id);
    outbox.next.push({ status: 'unsure' });
    await send(id);
    expect(await act(id, 'stop')).toBe('ok');
    const duplicate = await meet(rep, { prospect_email: email });
    await plan(duplicate);
    expect(await row(duplicate)).toMatchObject({ state: 'held', reason: 'earlier_contact' });
    expect(mails()).toBe(1);
  });

  it('a crash after claiming but before sending is not guessed at either', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    outbox.next.push(new Error('socket closed'));
    expect(await send(id)).toEqual({ kind: 'done', result: 'unsure' });
    expect((await row(id)).reason).toBe('unsure');
  });

  it('two workers, one send', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const results = await Promise.all([send(id), send(id), send(id)]);
    expect(mails()).toBe(1);
    expect(results.filter((r) => r.kind === 'done' && r.result === 'sent')).toHaveLength(1);
  });

  it('two workers through the real job queue, one send', async () => {
    const id = await meet();
    await plan(id);
    const r = await row(id);
    await db.query(`delete from public.jobs`);
    await dueNow(id);
    for (let i = 0; i < 2; i++)
      await db.query(
        `insert into public.jobs(type, user_id, payload) values ('autopilot_send', $1, $2::jsonb)`,
        [rep.userId, JSON.stringify({ send_id: r.id, version: r.version })],
      );
    const handlers: Handlers = {
      autopilot_plan: createAutopilotPlanHandler(makeDeps()),
      autopilot_send: createAutopilotSendHandler(makeDeps()),
    };
    const worker = (name: string) =>
      runNext({
        store: pgliteJobStore(db),
        handlers,
        worker: name,
        budget: createBudget(60_000),
        random: () => 0.5,
        alert: () => {},
      });
    await Promise.all([worker('a'), worker('b')]);
    expect(mails()).toBe(1);
    expect((await row(id)).state).toBe('sent');
  });

  it('a definite "not now" is tried again as the same message, then handed to the rep', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    outbox.next.push({ status: 'not_sent', retry: true }, { status: 'not_sent', retry: true });
    expect(await send(id)).toEqual({ kind: 'retry' });
    expect((await row(id)).state).toBe('planned');
    expect(await send(id, 'first', makeDeps(), true)).toEqual({ kind: 'wait', seconds: 45 });
    await pastPacingWindow();
    expect(await send(id, 'first', makeDeps(), true)).toEqual({ kind: 'done', result: 'refused' });
    const r = await row(id);
    expect(r).toMatchObject({ state: 'failed', reason: 'refused' });
    expect(new Set(outbox.calls).size).toBe(1);
    expect(await act(id, 'retry', { p_version: r.version })).toBe('ok');
    await plan(id);
    expect((await row(id)).state).toBe('planned');
  });

  it('cannot finish a new attempt by replaying the result of an older one', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const r = await row(id);
    const box = await connection(rep.userId);
    const first = {
      sendId: r.id,
      userId: rep.userId,
      version: r.version,
      detailsRevision: 1,
      to: r.to_email!,
      from: box.address,
      connectionId: box.connectionId,
      attemptId: crypto.randomUUID(),
      snapshot: (await store.facts(id, rep.userId, 'first'))!.send_snapshot,
    };
    expect(await store.claim(first)).toBe('claimed');
    expect(await store.claim({ ...first, dispatch: true })).toBe('dispatched');
    expect(await store.finish(r.id, rep.userId, first.attemptId, 'not_sent')).toBe(true);
    await pastPacingWindow();
    const second = { ...first, attemptId: crypto.randomUUID() };
    expect(await store.claim(second)).toBe('claimed');
    expect(await store.claim({ ...second, dispatch: true })).toBe('dispatched');
    expect(await store.finish(r.id, rep.userId, first.attemptId, 'not_sent')).toBe(false);
    expect(await store.claim({ ...first, attemptId: crypto.randomUUID() })).toBe('not_planned');
    expect(await store.finish(r.id, rep.userId, second.attemptId, 'sent')).toBe(true);
  });

  it('a signed-out mailbox holds the message and asks for one reconnect', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    signedOut = true;
    await send(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'mailbox' });
    signedOut = false;
    await connect(rep.userId);
    await plan(id);
    expect((await row(id)).state).toBe('planned');
    await dueNow(id);
    outbox.next.push({ status: 'signed_out' });
    await send(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'mailbox' });
    expect(outbox.sent.size).toBe(0);
  });

  it('a message hours late gets a new time instead of going out in the afternoon', async () => {
    const id = await meet();
    await plan(id);
    await db.query(
      `update public.autopilot_sends set due_at = now() - interval '4 hours' where session_id = $1`,
      [id],
    );
    expect(await send(id)).toEqual({ kind: 'done', result: 'late' });
    expect(mails()).toBe(0);
    expect(Date.parse((await row(id)).due_at as unknown as string)).toBeGreaterThan(Date.now());
  });
});

describe('what lands between the plan and the send stops it', () => {
  const changes: [string, (id: string, email: string) => Promise<unknown>, string][] = [
    [
      'a reply',
      (id) =>
        db.query(`update public.sessions set followup_outcome = 'replied' where id = $1`, [id]),
      'replied',
    ],
    [
      'a booking',
      (id) =>
        db.query(
          `select public.record_booking($1, 'confirmed', $2, now(), 'x@example.com', 'X', null)`,
          [crypto.randomUUID(), id],
        ),
      'booked',
    ],
    [
      'a booking marked by hand',
      (id) => db.query('select public.mark_session_booked($1, $2)', [id, rep.userId]),
      'booked',
    ],
    [
      'an opt-out',
      async (id, email) =>
        rpc('autopilot_opt_out', {
          p_user_id: rep.userId,
          p_address_hash: await rpc('autopilot_address_hash', {
            p_user_id: rep.userId,
            p_email: email,
          }),
        }),
      'opted_out',
    ],
    [
      'a request for contact',
      (id) =>
        db.query(
          `insert into public.prospect_requests(session_id, kind, channel, contact_value, consent_version, consent_at, requester_token_hash)
         select $1, 'details', 'email', 'x@example.com', 'v1', now(), repeat('a', 64)`,
          [id],
        ),
      'replied',
    ],
    [
      'a send by hand',
      (id) => db.query('select public.mark_followup_sent($1, $2)', [id, rep.userId]),
      'sent_by_hand',
    ],
    [
      'met in person',
      (id) => db.query('select public.mark_met_in_person($1, $2)', [id, rep.userId]),
      'met_in_person',
    ],
    [
      'an erasure request',
      (id) =>
        db.query(`select public.prospect_remove_session($1, $2, 'first_visit')`, [id, rep.userId]),
      'removed',
    ],
    [
      'a voided lead',
      (id) => db.query('select public.void_session($1, $2)', [id, rep.userId]),
      'removed',
    ],
    ['Stop', (id) => act(id, 'stop'), 'rep'],
  ];
  it.each(changes)('%s', async (_, change, reason) => {
    const email = `tom.smith.${crypto.randomUUID().slice(0, 6)}@buildrite.co.uk`;
    const id = await meet(rep, { prospect_email: email });
    await plan(id);
    const before = await row(id);
    await dueNow(id);
    await change(id, email);
    expect(await row(id)).toMatchObject({ state: 'stopped', reason });
    // The job for the version planned earlier still arrives.
    await sendOne(makeDeps(), {
      sendId: before.id,
      userId: rep.userId,
      version: before.version,
      lastTry: false,
    });
    expect(mails()).toBe(0);
  });

  it.each(changes)('%s, in the last moment after the checks', async (_, change) => {
    const email = `tom.smith.${crypto.randomUUID().slice(0, 6)}@buildrite.co.uk`;
    const id = await meet(rep, { prospect_email: email });
    await plan(id);
    await dueNow(id);
    // Everything was read and allowed; the change commits just before the claim.
    const late = makeDeps({
      store: {
        ...store,
        claim: async (args) => {
          await change(id, email);
          return store.claim(args);
        },
      },
    });
    await send(id, 'first', late);
    expect(mails()).toBe(0);
    expect((await row(id)).state).toBe('stopped');
  });

  it.each(changes)('%s, after reservation and before dispatch', async (_, change, reason) => {
    const email = `tom.smith.${crypto.randomUUID().slice(0, 6)}@buildrite.co.uk`;
    const id = await meet(rep, { prospect_email: email });
    await plan(id);
    await dueNow(id);
    await send(
      id,
      'first',
      makeDeps({
        store: {
          ...store,
          claim: async (args) => {
            const result = await store.claim(args);
            if (result === 'claimed') await change(id, email);
            return result;
          },
        },
      }),
    );
    expect(mails()).toBe(0);
    expect(await row(id)).toMatchObject({ state: 'stopped', reason });
  });

  it('the claim refuses by itself, even if nothing had stopped the row', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const r = await row(id);
    const email = (
      await one<{ e: string }>('select prospect_email as e from public.sessions where id = $1', [
        id,
      ])
    ).e;
    const box = await connection(rep.userId);
    const claimArgs = {
      connectionId: box.connectionId,
      from: box.address,
      attemptId: crypto.randomUUID(),
      snapshot: (await store.facts(id, rep.userId, 'first'))!.send_snapshot,
    };
    const claim = () =>
      store.claim({
        ...claimArgs,
        sendId: r.id,
        userId: rep.userId,
        version: r.version,
        detailsRevision: 1,
        to: email,
      });
    await db.query(`alter table public.sessions disable trigger sessions_autopilot`);
    await db.query(`update public.sessions set followup_outcome = 'replied' where id = $1`, [id]);
    expect(await claim()).toBe('closed');
    await db.query(`update public.sessions set followup_outcome = null where id = $1`, [id]);
    await db.query(`alter table public.sessions enable trigger sessions_autopilot`);
    await db.query(`insert into public.do_not_contact values ($1, $2, 'opted_out')`, [
      rep.userId,
      r.to_hash,
    ]);
    expect(await claim()).toBe('do_not_contact');
    await db.query(`delete from public.do_not_contact`);
    await db.query(`update public.autopilot_settings set paused_at = now() where user_id = $1`, [
      rep.userId,
    ]);
    expect(await claim()).toBe('off');
    await db.query(
      `update public.autopilot_settings set paused_at = null, approved_count = 0 where user_id = $1`,
      [rep.userId],
    );
    expect(await claim()).toBe('needs_approval');
    await connect(rep.userId);
    expect(
      await store.claim({
        sendId: r.id,
        userId: rep.userId,
        version: r.version,
        detailsRevision: 1,
        to: 'someone@else.example',
        ...claimArgs,
      }),
    ).toBe('changed');
    expect(
      await store.claim({
        sendId: r.id,
        userId: rep.userId,
        version: r.version,
        detailsRevision: 2,
        to: email,
        ...claimArgs,
      }),
    ).toBe('changed');
    claimArgs.snapshot = (await store.facts(id, rep.userId, 'first'))!.send_snapshot;
    expect(await claim()).toBe('claimed');
    expect(await claim()).toBe('not_planned');
  });
});

describe('Send now', () => {
  const SATURDAY = '2027-01-09T10:00:00Z';
  let tester: Fixture;
  let before: number;

  beforeAll(async () => {
    tester = await seedFixture(db, { cards: 26 });
  });
  beforeEach(async () => {
    before = Date.now();
    vi.setSystemTime(new Date(SATURDAY));
    await connect(tester.userId);
    await db.query(
      "update public.autopilot_sends set due_at = now() + interval '3 days' where user_id = $1 and state = 'planned'",
      [tester.userId],
    );
  });
  afterEach(() => vi.setSystemTime(before));

  const planned = async () => {
    const id = await meet(tester);
    expect(await plan(id, 'first', tester.userId)).toEqual({ kind: 'saved', state: 'planned' });
    return id;
  };
  const sendNow = async (id: string, version: number, kind: SendKind = 'first') =>
    act(
      id,
      'send_now',
      {
        p_kind: kind,
        p_version: version,
        p_snapshot: (await store.facts(id, tester.userId, kind))?.send_snapshot ?? null,
      },
      tester.userId,
    );

  it('sends on Saturday despite a stuck older Send now and an older scheduled send', async () => {
    const scheduled = await planned();
    const stuck = await planned();
    const ready = await planned();
    await db.query(
      "update public.sessions set registered_at = now() - interval '5 minutes' where id in ($1, $2)",
      [scheduled, stuck],
    );
    await dueNow(scheduled);
    await db.query("update public.jobs set run_after = now() where payload->>'send_id' = $1", [
      (await row(scheduled)).id,
    ]);
    expect(await sendNow(stuck, (await row(stuck)).version)).toBe('ok');
    await db.query(
      "update public.jobs set run_after = now() + interval '2 minutes' where payload->>'send_id' = $1",
      [(await row(stuck)).id],
    );
    expect(await sendNow(ready, (await row(ready)).version)).toBe('ok');
    expect(await send(ready)).toEqual({ kind: 'done', result: 'sent' });
    expect(mails()).toBe(1);
  });

  it('gives a ready Send now priority over an older scheduled send', async () => {
    vi.setSystemTime(new Date('2027-01-11T10:00:00Z'));
    const older = await planned();
    const immediate = await planned();
    await db.query(
      "update public.sessions set registered_at = now() - interval '5 minutes' where id = $1",
      [older],
    );
    await dueNow(older);
    await db.query("update public.jobs set run_after = now() where payload->>'send_id' = $1", [
      (await row(older)).id,
    ]);
    expect(await sendNow(immediate, (await row(immediate)).version)).toBe('ok');
    expect(await send(older)).toEqual({ kind: 'wait', seconds: 45 });
    expect(await send(immediate)).toEqual({ kind: 'done', result: 'sent' });
  });

  it('queues and sends exactly one Saturday version on double tap and counts one approval', async () => {
    const id = await planned();
    await db.query('update public.autopilot_settings set approved_count = 2 where user_id = $1', [
      tester.userId,
    ]);
    const waiting = await meet(tester);
    await plan(waiting, 'first', tester.userId);
    expect((await row(waiting)).reason).toBe('needs_approval');
    const { version } = await row(id);
    expect((await Promise.all([sendNow(id, version), sendNow(id, version)])).sort()).toEqual([
      'changed',
      'ok',
    ]);
    const approved = await row(id);
    expect(approved).toMatchObject({
      state: 'planned',
      counted_approval: true,
      version: version + 1,
      send_now_version: version + 1,
    });
    expect(approved.approved_at).toBeTruthy();
    expect(Date.parse(approved.due_at!)).toBe(Date.parse(SATURDAY));
    expect(
      await one(
        "select count(*)::int as count from public.jobs where type = 'autopilot_send' and payload = jsonb_build_object('send_id', $1::uuid, 'version', $2::int) and run_after = $3",
        [approved.id, approved.version, approved.due_at],
      ),
    ).toEqual({ count: 1 });
    expect(await rawPlan(id, 'first', tester.userId)).toEqual({ kind: 'unchanged' });
    expect(await rawPlan(waiting, 'first', tester.userId)).toEqual({
      kind: 'saved',
      state: 'planned',
    });
    await Promise.all([send(id), send(id)]);
    expect((await row(id)).state).toBe('sent');
    expect(mails()).toBe(1);
  });

  it('replans an ordinary Saturday message and refuses a nudge or stale version', async () => {
    const id = await planned();
    const original = await row(id);
    await dueNow(id);
    expect(await send(id)).toEqual({ kind: 'done', result: 'send_day' });
    expect(await sendNow(id, original.version)).toBe('changed');
    expect(new Date((await row(id)).due_at!).toISOString()).toBe('2027-01-11T09:00:00.000Z');
    await db.query(
      `insert into public.autopilot_sends(session_id, user_id, kind, state, due_at, subject, body, to_hash)
       values ($1, $2, 'nudge', 'planned', now(), 'Reminder', 'Checking in', $3)`,
      [id, tester.userId, original.to_hash],
    );
    expect(await sendNow(id, (await row(id, 'nudge')).version, 'nudge')).toBe('invalid');
    expect((await row(id, 'nudge')).send_now_version).toBeNull();
    expect(mails()).toBe(0);
  });

  it('Send all now reports changed rows and never queues either version twice', async () => {
    const unchanged = await planned();
    const changed = await planned();
    const rows = await Promise.all(
      [unchanged, changed].map(async (sessionId) => ({
        sessionId,
        version: (await row(sessionId)).version,
      })),
    );
    // The edit invalidates the draft before the queued planner has incremented its version.
    await db.query("update public.sessions set prospect_name = 'Tim Example' where id = $1", [
      changed,
    ]);
    vi.doMock('@/lib/env', () => ({ env: { AUTOPILOT_ENABLED: true } }));
    vi.doMock('@/lib/api', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/lib/api')>()),
      withRep:
        (handler: (rep: { userId: string }, request: Request) => Promise<Response>) =>
        (request: Request) =>
          handler({ userId: tester.userId }, request),
    }));
    vi.doMock('@/lib/autopilot/deps', () => ({ autopilotDeps: makeDeps, autopilotRpc: rpc }));
    try {
      const { POST } = await import('@/app/api/autopilot/sends/route');
      const tap = async () =>
        (
          await POST(
            new Request('https://app.example/api/autopilot/sends', {
              method: 'POST',
              headers: { 'sec-fetch-site': 'same-origin' },
              body: JSON.stringify({ action: 'send_all_now', rows }),
            }),
          )
        ).json();
      expect(await tap()).toEqual({ skipped: 1, failed: 0 });
      expect(await tap()).toEqual({ skipped: 2, failed: 0 });
      expect(kickWorkers).toHaveBeenCalledTimes(2);
      expect((await row(changed)).version).toBe(rows[1]!.version);
      expect(await send(unchanged)).toEqual({ kind: 'done', result: 'sent' });
      expect(mails()).toBe(1);
    } finally {
      vi.doUnmock('@/lib/env');
      vi.doUnmock('@/lib/api');
      vi.doUnmock('@/lib/autopilot/deps');
    }
  });

  it('puts rep edits back on the normal schedule and supersedes the immediate job', async () => {
    const id = await planned();
    expect(await sendNow(id, (await row(id)).version)).toBe('ok');
    const { id: sendId, version } = await row(id);
    expect(
      await act(
        id,
        'edit',
        { p_version: version, p_subject: 'Hello', p_body: 'Edited words.' },
        tester.userId,
      ),
    ).toBe('ok');
    expect(await row(id)).toMatchObject({
      send_now_version: null,
      state: 'held',
      reason: 'checking',
    });
    expect(
      await sendOne(makeDeps(), { sendId, userId: tester.userId, version, lastTry: false }),
    ).toEqual({ kind: 'done', result: 'superseded' });
    await rawPlan(id, 'first', tester.userId);
    expect(await row(id)).toMatchObject({
      state: 'planned',
      body: 'Edited words.',
      send_now_version: null,
    });
    expect(new Date((await row(id)).due_at!).toISOString()).toBe('2027-01-11T09:00:00.000Z');
    expect(mails()).toBe(0);
  });

  it.each(['name', 'page link', 'late'] as const)(
    'clears the bypass when %s forces a replan',
    async (change) => {
      const id = await planned();
      expect(await sendNow(id, (await row(id)).version)).toBe('ok');
      if (change === 'name') {
        await db.query("update public.sessions set prospect_name = 'Tim Example' where id = $1", [
          id,
        ]);
      } else if (change === 'page link') {
        await db.query(
          "update public.profiles set booking_url = 'https://cal.com/example/intro' where id = $1",
          [tester.userId],
        );
      } else {
        vi.setSystemTime(new Date('2027-01-09T14:00:00Z'));
      }
      await send(id);
      expect((await row(id)).send_now_version).toBeNull();
      expect(mails()).toBe(0);
    },
  );

  it.each(['paused', 'mailbox', 'opted_out'] as const)('still refuses when %s', async (reason) => {
    const id = await planned();
    const another = await planned();
    expect(await sendNow(id, (await row(id)).version)).toBe('ok');
    if (reason === 'paused') {
      await db.query('update public.autopilot_settings set paused_at = now() where user_id = $1', [
        tester.userId,
      ]);
    } else if (reason === 'mailbox') {
      await db.query(
        "update public.mailbox_connections set status = 'disconnected' where user_id = $1",
        [tester.userId],
      );
    } else {
      for (const sid of [id, another]) {
        await rpc('autopilot_opt_out', {
          p_user_id: tester.userId,
          p_address_hash: (await row(sid)).to_hash,
          p_address_only: true,
        });
      }
    }
    expect(await sendNow(another, (await row(another)).version)).toBe(
      reason === 'opted_out' ? 'gone' : reason,
    );
    await send(id);
    expect((await row(id)).send_now_version).toBeNull();
    expect(mails()).toBe(0);
  });

  it('clears the bypass and uses the next allowed day at the daily limit', async () => {
    const id = await planned();
    expect(await sendNow(id, (await row(id)).version)).toBe('ok');
    await db.query(
      `insert into public.autopilot_dispatches(attempt_id, user_id, mailbox_key, dispatched_at, finished_at)
       select gen_random_uuid(), $1, public.autopilot_address_hash($1, address),
              now() - interval '2 hours', now() - interval '2 hours'
         from public.mailbox_connections, generate_series(1, 40) where user_id = $1`,
      [tester.userId],
    );
    expect(await send(id)).toEqual({ kind: 'done', result: 'daily_limit' });
    const deferred = await one<{ limit_deferred: boolean }>(
      'select limit_deferred from public.autopilot_sends where session_id = $1',
      [id],
    );
    expect(deferred.limit_deferred).toBe(true);
    expect((await row(id)).send_now_version).toBeNull();
    expect(new Date((await row(id)).due_at!).toISOString()).toBe('2027-01-11T09:00:00.000Z');
    expect(mails()).toBe(0);
    // Tapped again, it says so instead of showing a send that cannot go.
    const before = await row(id);
    expect(await sendNow(id, before.version)).toBe('limit');
    expect(await row(id)).toEqual(before);
  });

  it('does not dispatch an ordinary Friday reservation after midnight', async () => {
    vi.setSystemTime(new Date('2027-01-08T23:59:59Z'));
    await connect(tester.userId);
    const id = await planned();
    await dueNow(id);
    const claim = vi.fn(async (args: Parameters<typeof store.claim>[0]) => {
      const result = await store.claim(args);
      if (result === 'claimed') vi.setSystemTime(new Date('2027-01-09T00:00:00Z'));
      return result;
    });
    expect(await send(id, 'first', makeDeps({ store: { ...store, claim } }))).toEqual({
      kind: 'done',
      result: 'send_day',
    });
    expect(claim).toHaveBeenCalledTimes(1);
    expect(mails()).toBe(0);
  });
});

describe('editing', () => {
  it('sends the rep’s words, at the same time', async () => {
    const id = await meet();
    await plan(id);
    const r = await row(id);
    expect(
      await act(id, 'edit', { p_version: r.version, p_subject: 'Hello', p_body: 'My own words.' }),
    ).toBe('ok');
    expect((await row(id)).due_at).toEqual(r.due_at);
    // A newly written page does not replace them.
    await db.query(
      `update public.sessions set enrichment_status = 'completed', generated_pitch = 'A new note.' where id = $1`,
      [id],
    );
    await plan(id);
    await dueNow(id);
    await send(id);
    const mail = [...outbox.sent.values()][0]!;
    expect(mail.subject).toBe('Hello');
    expect(mail.text).toContain('My own words.');
  });

  it('an edit during sending: before the claim it wins, after it the rep is told', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    const r = await row(id);
    const before = makeDeps({
      store: {
        ...store,
        claim: async (args) => {
          await act(id, 'edit', {
            p_version: r.version,
            p_subject: 'Better',
            p_body: 'Better words.',
          });
          return store.claim(args);
        },
      },
    });
    await send(id, 'first', before);
    expect(mails()).toBe(0); // the old words did not go
    let answer: unknown;
    const mailbox = await connection(rep.userId);
    const box = {
      ...openFakeMailbox(mailbox.address, fakeVars, outbox),
      connectionId: mailbox.connectionId,
    };
    const during = makeDeps({
      openMailbox: async () => ({
        ...box,
        send: async (message, key) => {
          const now = await row(id);
          answer = await act(id, 'edit', {
            p_version: now.version,
            p_subject: 'Late',
            p_body: 'Too late.',
          });
          return box.send(message, key);
        },
      }),
    });
    await dueNow(id);
    await send(id, 'first', during);
    expect(answer).toBe('sending');
    expect(mails()).toBe(1);
    expect([...outbox.sent.values()][0]!.text).toContain('Better words.');
    expect((await row(id)).body).toBe('Better words.');
  });

  it('a new name or address drops words written for the old one', async () => {
    const id = await meet();
    await plan(id);
    const r = await row(id);
    await act(id, 'edit', {
      p_version: r.version,
      p_subject: 'Hi',
      p_body: 'Hi Tom, my own words.',
    });
    await saveDetails(id, rep.userId, {
      prospect_name: 'Tim Smith',
      prospect_email: 'tim.smith@buildrite.co.uk',
    });
    await dueNow(id);
    await send(id);
    expect(mails()).toBe(0);
    expect((await row(id)).body).toContain('Hi Tim,');
  });

  it('refuses a tap on something out of date', async () => {
    const id = await meet();
    await plan(id);
    const r = await row(id);
    expect(await act(id, 'edit', { p_version: r.version + 1, p_subject: 'a', p_body: 'b' })).toBe(
      'changed',
    );
    expect(await act(id, 'edit', { p_subject: 'a', p_body: 'b' })).toBe('changed');
  });
});

describe('the first three need the rep', () => {
  it('waits for approval, then goes by itself', async () => {
    await connect(rep.userId, 0);
    const ids = [await meet(), await meet(), await meet(), await meet()];
    for (const id of ids) {
      await plan(id);
      expect(await row(id)).toMatchObject({ state: 'held', reason: 'needs_approval' });
    }
    for (const id of ids.slice(0, 3)) {
      expect(await act(id, 'approve', { p_version: (await row(id)).version })).toBe('ok');
      await plan(id);
      expect((await row(id)).state).toBe('planned');
    }
    await plan(ids[3]!);
    expect((await row(ids[3]!)).state).toBe('planned');
    // Approving twice counts once.
    expect(await act(ids[0]!, 'approve', { p_version: (await row(ids[0]!)).version })).toBe(
      'invalid',
    );
    expect(
      (
        await one<{ n: number }>(
          'select approved_count as n from public.autopilot_settings where user_id = $1',
          [rep.userId],
        )
      ).n,
    ).toBe(3);
  });

  it('counts a changed draft only once and still requires its fresh approval after the third tap', async () => {
    await connect(rep.userId, 2);
    const id = await meet();
    await plan(id);
    expect(await act(id, 'approve', { p_version: (await row(id)).version })).toBe('ok');
    await plan(id);
    await db.query(
      "update public.sessions set enrichment_status = 'completed', generated_pitch = 'Here is a new note about your tools.' where id = $1",
      [id],
    );
    await dueNow(id);
    await send(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'needs_approval' });
    expect(await act(id, 'approve', { p_version: (await row(id)).version })).toBe('ok');
    await plan(id);
    expect((await row(id)).state).toBe('planned');
    const count = await one<{ approved_count: number }>(
      'select approved_count from public.autopilot_settings where user_id = $1',
      [rep.userId],
    );
    expect(count.approved_count).toBe(3);
    expect(mails()).toBe(0);
  });

  it('approval is for the words seen, not later ones', async () => {
    await connect(rep.userId, 0);
    const id = await meet();
    await plan(id);
    await act(id, 'approve', { p_version: (await row(id)).version });
    await plan(id);
    await db.query(
      `update public.sessions set enrichment_status = 'completed', generated_pitch = 'Here is a different note about your depot.' where id = $1`,
      [id],
    );
    await dueNow(id);
    await send(id);
    expect(mails()).toBe(0);
    expect(await row(id)).toMatchObject({
      state: 'held',
      reason: 'needs_approval',
      approved_at: null,
    });
  });
});

describe('Hold and the switch', () => {
  it('Hold works before anything is planned and until it is let go', async () => {
    const id = await meet();
    expect(await act(id, 'hold')).toBe('ok');
    await plan(id);
    let r = await row(id);
    expect(r).toMatchObject({ state: 'held', reason: 'rep_hold' });
    expect(await act(id, 'release', { p_version: r.version })).toBe('ok');
    await plan(id);
    r = await row(id);
    expect(r.state).toBe('planned');
  });

  it('switching off keeps everything back; switching on gives a new preview', async () => {
    const id = await meet();
    await plan(id);
    const settings = (enabled: boolean) =>
      rpc('autopilot_save_settings', {
        p_user_id: rep.userId,
        p_enabled: enabled,
        p_send_minute: null,
        p_paused: null,
      });
    await settings(false);
    await dueNow(id);
    await send(id);
    expect(mails()).toBe(0);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'paused' });
    await db.query('delete from public.jobs');
    await settings(true);
    const queued = await db.query(
      `select payload->>'session_id' as id from public.jobs where type = 'autopilot_plan'`,
    );
    expect(queued.rows).toContainEqual({ id });
    await plan(id);
    const r = await row(id);
    expect(r.state).toBe('planned');
    expect(Date.parse(r.due_at as unknown as string)).toBeGreaterThan(
      Date.now() + 2 * 3_600_000 - 5000,
    );
  });

  it('a new send time moves what is waiting, with a job for it', async () => {
    const id = await meet();
    await plan(id);
    const due = new Date(Date.now() + 5 * 3_600_000).toISOString();
    await rpc('autopilot_set_due', { p_user_id: rep.userId, p_due_at: due });
    const r = await row(id);
    expect(new Date(r.due_at as unknown as string).toISOString()).toBe(due);
    const jobs = await db.query(
      `select 1 from public.jobs where payload->>'send_id' = $1 and (payload->>'version')::int = $2`,
      [r.id, r.version],
    );
    expect(jobs.rows).toHaveLength(1);
  });

  it('a new send time preserves a planned nudge on its third local day', async () => {
    seesReplies = true;
    const id = await sentFirst();
    await plan(id, 'nudge');
    const nudge = await row(id, 'nudge');
    const due = new Date(Date.now() + 5 * 3_600_000).toISOString();
    await rpc('autopilot_set_due', { p_user_id: rep.userId, p_due_at: due });
    expect(await row(id, 'nudge')).toEqual(nudge);
  });
});

describe('the nudge', () => {
  it('replans a persisted nudge whose due time is before the third local day', async () => {
    seesReplies = true;
    const id = await sentFirst();
    await plan(id, 'nudge');
    const planned = await row(id, 'nudge');
    await dueNow(id, 'nudge');
    await send(id, 'nudge');
    expect(mails()).toBe(1);
    expect(await row(id, 'nudge')).toMatchObject({ state: 'planned', due_at: planned.due_at });
  });

  it('asks the rep first, then goes once, on the third day', async () => {
    const id = await sentFirst();
    const queued = await one<{ days: number }>(
      `select extract(epoch from (run_after - now())) / 86400 as days from public.jobs where payload->>'session_id' = $1 and payload->>'kind' = 'nudge'`,
      [id],
    );
    expect(Number(queued.days)).toBeGreaterThan(2.8);
    await threeDaysOn(id);
    await plan(id, 'nudge');
    let r = await row(id, 'nudge');
    expect(r).toMatchObject({ state: 'held', reason: 'reply_unknown' });
    expect(await act(id, 'no_reply', { p_kind: 'nudge', p_version: r.version })).toBe('ok');
    await plan(id, 'nudge');
    await dueNow(id, 'nudge');
    expect(await send(id, 'nudge')).toEqual({ kind: 'done', result: 'sent' });
    expect(mails()).toBe(2);
    r = await row(id, 'nudge');
    const nudge = outbox.sent.get(r.idempotency_key)!;
    expect(nudge.inReplyTo).toContain((await row(id)).idempotency_key);
    // Never a third.
    expect(await plan(id, 'nudge')).toEqual({ kind: 'none' });
    expect(await plan(id)).toEqual({ kind: 'none' });
    const more = await db.query(`select 1 from public.autopilot_sends where session_id = $1`, [id]);
    expect(more.rows).toHaveLength(2);
  });

  it('asks for a reconnect before asking whether there was a reply', async () => {
    const id = await sentFirst();
    await threeDaysOn(id);
    signedOut = true;
    await plan(id, 'nudge');
    expect(await row(id, 'nudge')).toMatchObject({ state: 'held', reason: 'mailbox' });
    expect(mails()).toBe(1);
  });

  it('an old "no reply yet" does not count', async () => {
    const id = await sentFirst();
    await threeDaysOn(id);
    await plan(id, 'nudge');
    await act(id, 'no_reply', { p_kind: 'nudge', p_version: (await row(id, 'nudge')).version });
    await plan(id, 'nudge');
    await db.query(
      `update public.autopilot_sends set no_reply_confirmed_at = now() - interval '2 days' where session_id = $1 and kind = 'nudge'`,
      [id],
    );
    await dueNow(id, 'nudge');
    await send(id, 'nudge');
    expect(mails()).toBe(1);
    expect((await row(id, 'nudge')).reason).toBe('reply_unknown');
  });

  it('with a mailbox that sees replies: goes by itself, or stops on a reply or bounce', async () => {
    seesReplies = true;
    const quiet = await sentFirst();
    await threeDaysOn(quiet);
    await plan(quiet, 'nudge');
    expect((await row(quiet, 'nudge')).state).toBe('planned');

    const replied = await sentFirst({ prospect_email: 'tom.reply@buildrite.co.uk' });
    await threeDaysOn(replied);
    await plan(replied, 'nudge');
    await dueNow(replied, 'nudge');
    outbox.replies.set('tom.reply@buildrite.co.uk', 'replied'); // lands after the plan
    const calls = mails();
    await send(replied, 'nudge');
    expect(mails()).toBe(calls);
    expect(await row(replied, 'nudge')).toMatchObject({ state: 'stopped', reason: 'replied' });

    const bounced = await sentFirst({ prospect_email: 'tom.bounce@buildrite.co.uk' });
    await threeDaysOn(bounced);
    outbox.replies.set('tom.bounce@buildrite.co.uk', 'bounced');
    await plan(bounced, 'nudge');
    expect(await row(bounced, 'nudge')).toBeUndefined();
    const events = await db.query<{ kind: string }>(
      'select kind from public.autopilot_events where session_id = any($1) order by kind',
      [[replied, bounced]],
    );
    expect(events.rows.map((e) => e.kind)).toEqual(['bounced', 'replied', 'sent', 'sent']);
  });

  it.each(['reply', 'booking', 'callback request'])(
    'does not nudge when the same person has a %s on a second lead',
    async (outcome) => {
      const email = `tom.${outcome.replaceAll(' ', '-')}.duplicate@buildrite.co.uk`;
      const id = await sentFirst({ prospect_email: email });
      await threeDaysOn(id);
      seesReplies = true;
      await plan(id, 'nudge');
      await dueNow(id, 'nudge');
      const twin = await meet(rep, { prospect_email: email });
      if (outcome === 'reply') {
        await db.query("update public.sessions set followup_outcome = 'replied' where id = $1", [
          twin,
        ]);
      } else if (outcome === 'booking') {
        await db.query('select public.mark_session_booked($1, $2)', [twin, rep.userId]);
      } else {
        await db.query(
          `insert into public.prospect_requests(session_id, kind, channel, contact_value, consent_version, consent_at, requester_token_hash)
           values ($1, 'details', 'email', $2, 'v1', now(), repeat('a', 64))`,
          [twin, email],
        );
      }
      await send(id, 'nudge');
      expect(mails()).toBe(1);
      expect(await row(id, 'nudge')).toMatchObject({
        state: 'stopped',
        reason: outcome === 'booking' ? 'booked' : 'replied',
      });
    },
  );

  it('a booking after the first message ends it and is counted once', async () => {
    const id = await sentFirst();
    await threeDaysOn(id);
    await plan(id, 'nudge');
    for (let i = 0; i < 2; i++)
      await db.query(
        `select public.record_booking($1, 'confirmed', $2, now(), 'x@example.com', 'X', null)`,
        [crypto.randomUUID(), id],
      );
    expect(await row(id, 'nudge')).toMatchObject({ state: 'stopped', reason: 'booked' });
    const events = await db.query(
      `select 1 from public.autopilot_events where session_id = $1 and kind = 'booked'`,
      [id],
    );
    expect(events.rows).toHaveLength(1);
  });
});

describe('the way out', () => {
  const tokenIn = (text: string) => readOptOutToken(secret, /\/u\/([\w-]+)/.exec(text)![1]!)!;

  it('locks every matching card before any matching lead and sorts both by ID', async () => {
    const email = 'tom.lock.order@buildrite.co.uk';
    const ids = [
      await meet(rep, { prospect_email: email }),
      await meet(rep, { prospect_email: email }),
    ];
    const cardFree = crypto.randomUUID();
    await db.query('select public.create_rep_lead($1, $2)', [cardFree, rep.userId]);
    await saveDetails(cardFree, rep.userId, { prospect_email: email });
    ids.push(cardFree);
    const { rows: cards } = await db.query<{ card_id: string }>(
      'select card_id from public.sessions where id = any($1) and card_id is not null order by card_id',
      [ids],
    );

    await db.exec('begin');
    try {
      await db.exec(`
        create temp table lock_trace (position serial, kind text, id uuid);
        create or replace function public.lock_card(p_card_id uuid) returns void
        language sql as $$ insert into pg_temp.lock_trace(kind, id) values ('card', p_card_id) $$;
        create or replace function public.lock_session(p_session_id uuid) returns void
        language sql as $$ insert into pg_temp.lock_trace(kind, id) values ('session', p_session_id) $$;
      `);
      await db.query('select public.autopilot_opt_out($1, public.autopilot_address_hash($1, $2))', [
        rep.userId,
        email,
      ]);
      const { rows: locks } = await db.query('select kind, id from lock_trace order by position');
      expect(locks).toEqual([
        ...cards.map(({ card_id }) => ({ kind: 'card', id: card_id })),
        ...ids.sort().map((id) => ({ kind: 'session', id })),
      ]);
    } finally {
      await db.exec('rollback');
    }
  });

  it('retries the opt-out if a card is bound while the lead lock is taken', async () => {
    const email = 'tom.card.bind@buildrite.co.uk';
    const cardFree = crypto.randomUUID();
    await db.query('select public.create_rep_lead($1, $2)', [cardFree, rep.userId]);
    await saveDetails(cardFree, rep.userId, { prospect_email: email });
    await db.exec('begin');
    try {
      const { id: cardId } = await one<{ id: string }>(
        'select id from public.cards where code = $1',
        [rep.codes.at(-1)],
      );
      await db.query("select set_config('test.bound_card', $1, true)", [cardId]);
      await db.exec(`
        create or replace function public.lock_session(p_session_id uuid) returns void
        language sql as $$
          update public.sessions set card_id = current_setting('test.bound_card')::uuid
           where id = p_session_id
        $$;
      `);
      await expect(
        db.query('select public.autopilot_opt_out($1, public.autopilot_address_hash($1, $2))', [
          rep.userId,
          email,
        ]),
      ).rejects.toMatchObject({ code: '40001', message: 'session_card_changed' });
    } finally {
      await db.exec('rollback');
    }
  });

  it.each(['joins', 'leaves'])(
    'retries when a lead %s the address set while locks are taken',
    async (change) => {
      const email = 'tom.match.race@buildrite.co.uk';
      const first = await meet(rep, { prospect_email: email });
      const second = await meet(rep, { prospect_email: change === 'leaves' ? email : null });
      await db.exec('begin');
      try {
        await db.query(
          "select set_config('test.moved_lead', $1, true), set_config('test.new_email', $2, true)",
          [second, change === 'joins' ? email : 'moved@buildrite.co.uk'],
        );
        await db.exec(`
        create or replace function public.lock_session(p_session_id uuid) returns void
        language sql as $$
          update public.sessions set prospect_email = current_setting('test.new_email')
          where id = current_setting('test.moved_lead')::uuid
        $$;
      `);
        await expect(
          db.query('select public.autopilot_opt_out($1, public.autopilot_address_hash($1, $2))', [
            rep.userId,
            email,
          ]),
        ).rejects.toMatchObject({ code: '40001' });
      } finally {
        await db.exec('rollback');
      }
      expect(await one('select followup_outcome from sessions where id=$1', [first])).toEqual({
        followup_outcome: null,
      });
    },
  );

  it('works from the link alone, covers every lead with the address, and can be repeated', async () => {
    const email = 'tom.out@buildrite.co.uk';
    await sentFirst({ prospect_email: email });
    const twin = await meet(rep, { prospect_email: email.toUpperCase() });
    await plan(twin);
    const { userId, addressHash } = tokenIn([...outbox.sent.values()][0]!.text);
    expect(userId).toBe(rep.userId);
    for (let i = 0; i < 2; i++)
      expect(
        await rpc('autopilot_opt_out', { p_user_id: userId, p_address_hash: addressHash }),
      ).toBe(true);
    expect(await row(twin)).toMatchObject({ state: 'stopped', reason: 'opted_out' });
    const s = await one<{ o: string }>(
      'select followup_outcome as o from public.sessions where id = $1',
      [twin],
    );
    expect(s.o).toBe('dropped');
  });

  it('still holds after the lead is erased and the person is added again', async () => {
    const email = 'tom.gone@buildrite.co.uk';
    const id = await sentFirst({ prospect_email: email });
    const { userId, addressHash } = tokenIn([...outbox.sent.values()][0]!.text);
    await db.query('select public.delete_session($1, $2)', [id, rep.userId]);
    await rpc('autopilot_opt_out', { p_user_id: userId, p_address_hash: addressHash });
    const again = await meet(rep, { prospect_email: email });
    expect(await plan(again)).toEqual({ kind: 'none' });
    expect(await row(again)).toBeUndefined();
  });

  it('is per rep, and stores no address', async () => {
    const email = 'tom.shared@buildrite.co.uk';
    await sentFirst({ prospect_email: email });
    const { userId, addressHash } = tokenIn([...outbox.sent.values()][0]!.text);
    await rpc('autopilot_opt_out', { p_user_id: userId, p_address_hash: addressHash });
    const theirs = await meet(other, { prospect_email: email });
    await plan(theirs, 'first', other.userId);
    expect((await row(theirs)).state).toBe('planned');
    const all = await db.query('select * from public.do_not_contact');
    expect(JSON.stringify(all.rows)).not.toContain('buildrite');
  });
});

describe('one rep never sees or sends another’s', () => {
  it('refuses every function', async () => {
    const id = await meet(other);
    await plan(id, 'first', other.userId);
    await dueNow(id);
    const r = await row(id);
    expect(await store.facts(id, rep.userId, 'first')).toBeNull();
    expect(await store.send(r.id, rep.userId)).toBeNull();
    for (const action of ['stop', 'hold', 'approve', 'edit'])
      expect(await act(id, action, { p_version: r.version, p_subject: 'x', p_body: 'x' })).toBe(
        'gone',
      );
    expect(
      await store.claim({
        sendId: r.id,
        userId: rep.userId,
        version: r.version,
        detailsRevision: 1,
        to: 'x@y.co',
        connectionId: crypto.randomUUID(),
        from: 'rep@example.com',
        snapshot: 'fake-snapshot',
        attemptId: crypto.randomUUID(),
      }),
    ).toBe('gone');
    expect(await store.finish(r.id, rep.userId, null, 'sent')).toBe(false);
    expect(await store.signal(id, rep.userId, 'replied')).toBe(false);
    expect(await plan(id)).toEqual({ kind: 'none' });
    expect(
      await sendOne(makeDeps(), {
        sendId: r.id,
        userId: rep.userId,
        version: r.version,
        lastTry: false,
      }),
    ).toEqual({ kind: 'done', result: 'gone' });
    expect(mails()).toBe(0);
    expect(await row(id)).toEqual(r);
  });

  it('gives the API roles nothing, and RLS as the backstop', async () => {
    const tables = [
      'autopilot_settings',
      'autopilot_sends',
      'autopilot_events',
      'do_not_contact',
      'mailbox_connections',
      'autopilot_dispatches',
    ];
    const id = await meet(other);
    await plan(id, 'first', other.userId);
    await db.exec('set role authenticated');
    try {
      for (const t of tables)
        await expect(db.query(`select * from public.${t}`)).rejects.toThrow(/permission denied/);
      await expect(
        db.query(`select public.autopilot_facts($1, $2, 'first')`, [id, other.userId]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query(`select public.autopilot_opt_out($1, repeat('a', 64))`, [other.userId]),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('reset role');
    }
    await db.exec(
      `grant select on public.sessions, ${tables.map((t) => `public.${t}`).join(', ')} to authenticated`,
    );
    try {
      await db.exec(`set role authenticated; set request.jwt.claim.sub = '${rep.userId}'`);
      const seen = await db.query<{ user_id: string }>(
        'select user_id from public.autopilot_sends',
      );
      expect(seen.rows.length).toBeGreaterThan(0);
      expect(seen.rows.every((s) => s.user_id === rep.userId)).toBe(true);
      // Not even their own tokens.
      expect((await db.query('select * from public.mailbox_connections')).rows).toEqual([]);
    } finally {
      await db.exec(`reset role; reset request.jwt.claim.sub`);
      await db.exec(
        `revoke select on public.sessions, ${tables.map((t) => `public.${t}`).join(', ')} from authenticated`,
      );
    }
  });
});

describe('erasure and purge', () => {
  const left = async (id: string) =>
    (
      await db.query(
        'select 1 from public.autopilot_sends where session_id = $1 union all select 1 from public.autopilot_events where session_id = $1',
        [id],
      )
    ).rows.length;

  it('deleting the lead deletes every message and outcome', async () => {
    const id = await sentFirst();
    expect(await left(id)).toBeGreaterThan(0);
    await db.query('select public.delete_session($1, $2)', [id, rep.userId]);
    expect(await left(id)).toBe(0);
    // Its waiting nudge job finds nothing and ends.
    expect(await plan(id, 'nudge')).toEqual({ kind: 'none' });
  });

  it('the daily purge covers it, for a due removal and for an old lead', async () => {
    const removed = await meet();
    await plan(removed);
    await db.query(`select public.prospect_remove_session($1, $2, 'first_visit')`, [
      removed,
      rep.userId,
    ]);
    await db.query(
      `update public.sessions set erasure_requested_at = now() - interval '8 days' where id = $1`,
      [removed],
    );
    const old = await sentFirst();
    await db.query("select public.purge_expired_sessions(12, now() + interval '13 months')");
    expect(await left(removed)).toBe(0);
    expect(await left(old)).toBe(0);
  });

  it('deleting the account deletes the rest: settings, mailbox, do-not-contact', async () => {
    const gone = await seedFixture(db, { cards: 1 });
    await connect(gone.userId);
    await rpc('autopilot_opt_out', { p_user_id: gone.userId, p_address_hash: 'a'.repeat(64) });
    await db.query('delete from auth.users where id = $1', [gone.userId]);
    for (const t of ['autopilot_settings', 'mailbox_connections', 'do_not_contact'])
      expect(
        (await db.query(`select 1 from public.${t} where user_id = $1`, [gone.userId])).rows,
        t,
      ).toEqual([]);
    expect(
      await rpc('autopilot_opt_out', { p_user_id: gone.userId, p_address_hash: 'a'.repeat(64) }),
    ).toBe(false);
  });

  it('refuses to store a token that is not encrypted', async () =>
    expect(
      db.query(
        `update public.mailbox_connections set refresh_token_cipher = 'plain' where user_id = $1`,
        [rep.userId],
      ),
    ).rejects.toThrow(/check constraint/));
});

describe('handoff regressions', () => {
  it('holds a rep-entered work address until the rep confirms the exact recipient', async () => {
    const id = await meet(rep, { prospect_email: 'tom.confirm@buildrite.co.uk' });
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'unconfirmed_address' });
    expect(await act(id, 'clear', { p_version: (await row(id)).version })).toBe('ok');
    await plan(id);
    expect((await row(id)).state).toBe('planned');
    await saveDetails(id, rep.userId, {
      prospect_name: 'Tom Jones',
      prospect_email: 'tom.confirm@buildrite.co.uk',
    });
    await dueNow(id);
    await send(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'unconfirmed_address' });
    expect(mails()).toBe(0);
  });

  it('does not use an old authenticated mailbox after a mailbox replacement at claim time', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    try {
      await send(
        id,
        'first',
        makeDeps({
          store: {
            ...store,
            claim: async (args) => {
              await db.query(
                "update public.mailbox_connections set address = 'new-sender@example.com' where user_id = $1",
                [rep.userId],
              );
              return store.claim(args);
            },
          },
        }),
      );
      expect(mails()).toBe(0);
    } finally {
      await db.query('update public.mailbox_connections set address = $2 where user_id = $1', [
        rep.userId,
        `rep-${rep.userId.slice(0, 8)}@examplefleet.co.uk`,
      ]);
    }
  });

  it('does not send to the old address after the prospect provides a different one', async () => {
    const id = await meet();
    await plan(id);
    await dueNow(id);
    await send(
      id,
      'first',
      makeDeps({
        store: {
          ...store,
          claim: async (args) => {
            const result = await store.claim(args);
            if (result === 'claimed')
              await db.query(
                "update public.sessions set prospect_submitted_email = 'tom.personal@gmail.com', prospect_consent_at = now() where id = $1",
                [id],
              );
            return result;
          },
        },
      }),
    );
    expect(mails()).toBe(0);
    expect(await row(id)).toMatchObject({
      state: 'held',
      reason: 'unconfirmed_address',
      to_email: 'tom.personal@gmail.com',
    });
  });

  it('refuses a stale claim when consent for the selected address is removed', async () => {
    const id = await meet(rep, { prospect_email: null });
    await db.query(
      "update public.sessions set prospect_submitted_email = 'tom.consent@gmail.com', prospect_consent_at = now() where id = $1",
      [id],
    );
    await plan(id);
    await dueNow(id);
    await send(
      id,
      'first',
      makeDeps({
        store: {
          ...store,
          claim: async (args) => {
            await db.query('update public.sessions set prospect_consent_at = null where id = $1', [
              id,
            ]);
            return store.claim(args);
          },
        },
      }),
    );
    expect(mails()).toBe(0);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_email' });
  });
});

it('sends a saved default offer and a durable page for a card-free lead without a topic', async () => {
  const fixture = await seedFixture(db, { cards: 0 });
  const { userId } = fixture;
  await connect(userId);
  await db.query(
    "update profiles set booking_url = 'https://cal.com/sam-example/intro' where id = $1",
    [userId],
  );
  const id = crypto.randomUUID();
  await db.query('select create_rep_lead($1,$2,now())', [id, userId]);
  await saveDetails(id, userId, { problems: [] });
  expect(await rawPlan(id, 'first', userId)).toEqual({ kind: 'saved', state: 'held' });
  expect((await row(id)).reason).toBe('no_topic');
  expect(
    (await db.query('select code from cards where lead_page_session_id=$1', [id])).rows,
  ).toEqual([]);

  await db.query(
    "insert into playbook_entries(user_id, problem, headline, price, resource_url, is_default) values ($1, 'Scheduling', 'Get Fridays back', '£90 per month', 'https://example.test/case', true)",
    [userId],
  );
  expect(await plan(id, 'first', userId)).toEqual({ kind: 'saved', state: 'planned' });
  const page = await one<{ code: string }>('select code from cards where lead_page_session_id=$1', [
    id,
  ]);
  await dueNow(id);
  expect(await send(id)).toEqual({ kind: 'done', result: 'sent' });
  const [message] = [...outbox.sent.values()];
  expect(message?.text).toContain(
    'Get Fridays back\n£90 per month\nExample: https://example.test/case',
  );
  expect(message?.text).toContain(`Your page: https://app.example/c/${page.code}`);
  expect(message?.text).toContain('Book a time: https://cal.com/sam-example/intro');
  expect(message?.text).not.toMatch(/we talked|our conversation/);
});

it('plans and sends a work address the rep saw and saved', async () => {
  const id = await meet();
  await db.query('select save_reviewed_session_details($1, $2, $3, false)', [
    id,
    rep.userId,
    JSON.stringify({
      prospect_name: 'Tom Smith',
      prospect_company: 'BuildRite Plant Ltd',
      problems: ['Hiring'],
      prospect_email: 'tom.smith@buildrite.co.uk',
      capture_email_reviewed: true,
    }),
  ]);
  expect(await rawPlan(id)).toEqual({ kind: 'saved', state: 'planned' });
  await dueNow(id);
  expect(await send(id)).toEqual({ kind: 'done', result: 'sent' });
  expect(mails()).toBe(1);
});

it('holds a planned send when its page cannot be issued', async () => {
  const id = await meet();
  await plan(id);
  await db.query('delete from cards where lead_page_session_id=$1', [id]);
  expect(
    await rawPlan(
      id,
      'first',
      rep.userId,
      makeDeps({
        store: { ...store, ensurePage: async () => null },
      }),
    ),
  ).toEqual({ kind: 'saved', state: 'held' });
  expect(await row(id)).toMatchObject({ state: 'held', reason: 'page_unavailable', due_at: null });
});

it('leaves someone out even when their draft changed or was planned meanwhile', async () => {
  const id = await meet();
  expect(await plan(id)).toEqual({ kind: 'saved', state: 'planned' });
  const result = await one<{ r: string }>(
    'select autopilot_batch_review($1,$2,-1,null,true) as r',
    [id, rep.userId],
  );
  expect(result.r).toBe('ok');
  expect(await row(id)).toMatchObject({ state: 'held', rep_hold: true });
});

it('sends an edited draft from the batch after the rep changed their own title', async () => {
  await connect(rep.userId, 0);
  const id = await meet();
  await rawPlan(id);
  await db.query(
    "update autopilot_sends set body='My own words', edited_at=now() where session_id=$1",
    [id],
  );
  const before = await one<{ title: string | null }>('select title from profiles where id=$1', [
    rep.userId,
  ]);
  await db.query("update profiles set title='Regional lead' where id=$1", [rep.userId]);
  try {
    const deps = makeDeps();
    const facts = await store.facts(id, rep.userId, 'first');
    const preview = batchPreview(facts!, deps);
    expect(preview).not.toBeNull();
    const result = await one<{ r: string }>(
      'select autopilot_batch_review($1,$2,$3,$4,false) as r',
      [id, rep.userId, preview!.version, facts!.send_snapshot],
    );
    expect(result.r).toBe('ok');
    expect(await rawPlan(id)).toEqual({ kind: 'saved', state: 'planned' });
    expect(await row(id)).toMatchObject({ body: 'My own words' });
  } finally {
    await db.query('update profiles set title=$2 where id=$1', [rep.userId, before.title]);
  }
});

function sendView(rows: SendRow[]) {
  return sortSends(
    rows.map((row) => ({
      ...row,
      sessions: { prospect_name: 'Tom Smith', prospect_company: null },
    })),
    makeDeps().now(),
  );
}

it('leaves all seven batch approvals visible immediately with their send times', async () => {
  await connect(rep.userId, 0);
  const items = [];
  for (let i = 0; i < 7; i++) {
    const id = await meet();
    await rawPlan(id);
    items.push(batchPreview((await store.facts(id, rep.userId, 'first'))!, makeDeps())!);
  }

  expect(await approveBatch(rep.userId, items)).toEqual({ approved: 7, skipped: [] });
  const view = sendView(await Promise.all(items.map(({ sessionId }) => row(sessionId))));
  expect(view.needs).toEqual([]);
  expect(view.upcoming).toHaveLength(7);
  expect(view.upcoming.every(({ dueAt }) => dueAt && dueAt > makeDeps().now())).toBe(true);
  expect(checkRecipientDomain).toHaveBeenCalledTimes(7);
  expect(mails()).toBe(0);
});

it.each(['approve', 'release'] as const)('checks DNS in a single %s request', async (action) => {
  await connect(rep.userId, 0);
  const id = await meet();
  await plan(id);
  if (action === 'release') {
    await act(id, 'approve', { p_version: (await row(id)).version });
    await act(id, 'hold');
  }
  expect(
    await repAction(rep.userId, {
      sessionId: id,
      kind: 'first',
      action,
      version: (await row(id)).version,
    }),
  ).toBe('ok');
  expect(checkRecipientDomain).toHaveBeenCalledWith('buildrite.co.uk');
  expect(await row(id)).toMatchObject({ state: 'planned', due_at: expect.any(Date) });
});

it('keeps a slow approval visible as Checking until the durable job resolves DNS', async () => {
  await connect(rep.userId, 0);
  const id = await meet();
  await plan(id);
  checkRecipientDomain.mockResolvedValue('unknown');
  expect(
    await repAction(rep.userId, {
      sessionId: id,
      kind: 'first',
      action: 'approve',
      version: (await row(id)).version,
    }),
  ).toBe('ok');

  expect(sendView([await row(id)])).toMatchObject({
    upcoming: [{ sessionId: id, checking: true, dueAt: null }],
    needs: [],
  });
  expect(await send(id)).toEqual({ kind: 'done', result: 'superseded' });
  expect(mails()).toBe(0);

  const checkDomain = vi.fn().mockResolvedValueOnce('unknown').mockResolvedValueOnce('accepts');
  const handler = createAutopilotPlanHandler(makeDeps({ checkDomain }));
  const job = await one<Parameters<typeof handler>[0]['job']>(
    "select * from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1 order by run_after asc limit 1",
    [id],
  );
  const context = {
    job,
    defer: vi.fn((): never => {
      throw new Error('deferred');
    }),
    step: async (name, _estimate, run) => {
      const result = await run();
      job.steps = { [name]: result };
      return result;
    },
  } satisfies Parameters<typeof handler>[0];
  await expect(handler(context)).rejects.toThrow('deferred');
  expect(context.defer).toHaveBeenCalledWith(120);
  expect(sendView([await row(id)]).upcoming[0]?.checking).toBe(true);
  await handler(context);
  expect(sendView([await row(id)]).upcoming[0]?.dueAt).toBeGreaterThan(makeDeps().now());
  expect(checkDomain).toHaveBeenCalledTimes(2);
});

it('checks the corrected domain in the same request before offering a send', async () => {
  const id = await meet(rep, { prospect_email: 'tom.smith@gmial.com' });
  await rawPlan(id);
  checkRecipientDomain.mockResolvedValue('no_mail');
  expect(
    await repAction(rep.userId, {
      sessionId: id,
      kind: 'first',
      action: 'correct_email',
      version: (await row(id)).version,
    }),
  ).toBe('ok');
  expect(checkRecipientDomain).toHaveBeenCalledWith('gmail.com');
  expect(await row(id)).toMatchObject({
    state: 'held',
    reason: 'check_email',
    to_email: 'tom.smith@gmail.com',
  });
  expect(mails()).toBe(0);
});

it('shows a corrected address as checking while the check is slow', async () => {
  const id = await meet(rep, { prospect_email: 'tom.smith@gmial.com' });
  await rawPlan(id);
  checkRecipientDomain.mockResolvedValue('unknown');
  expect(
    await repAction(rep.userId, {
      sessionId: id,
      kind: 'first',
      action: 'correct_email',
      version: (await row(id)).version,
    }),
  ).toBe('ok');
  expect(await row(id)).toMatchObject({ state: 'held', reason: 'checking' });
});

it.each(['composer', 'legacy dock'] as const)(
  'stops a LinkedIn first message marked sent via the %s',
  async (path) => {
    const profile = 'https://www.linkedin.com/in/made-up-qr-lead';
    const id = await meet(rep, {
      prospect_email: null,
      prospect_name: null,
      linkedin_url: profile,
    });
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_email' });
    if (path === 'composer') {
      const { version } = await one<{ version: string }>(
        "select public.followup_save_version($1,$2,'linkedin','ai','Hi, good to meet you.',null,'passed') as version",
        [id, rep.userId],
      );
      const { handoff } = await one<{ handoff: string }>(
        'select public.followup_record_handoff($1,$2,$3,null,null,null) as handoff',
        [id, rep.userId, version],
      );
      expect(handoff).toBeTruthy();
      await db.query("select public.followup_record($1,$2,'marked_sent',null,$3)", [
        id,
        rep.userId,
        handoff,
      ]);
    } else {
      await db.query('select public.mark_followup_sent($1,$2)', [id, rep.userId]);
    }
    expect(await row(id)).toMatchObject({ state: 'stopped', reason: 'sent_by_hand' });
    await saveDetails(id, rep.userId, { linkedin_url: profile });
    await rawPlan(id);
    expect(await send(id)).toEqual({ kind: 'done', result: 'superseded' });
    expect(await row(id)).toMatchObject({ state: 'stopped', reason: 'sent_by_hand' });
    expect(mails()).toBe(0);
  },
);

it('approves a batch independently, leaves out exclusions and rechecks a newer draft', async () => {
  await connect(rep.userId, 2);
  const [changed, good, excluded, broken] = await Promise.all([meet(), meet(), meet(), meet()]);
  const deps = makeDeps();
  const items = [];
  for (const id of [changed, good, excluded, broken]) {
    await rawPlan(id);
    const facts = await store.facts(id, rep.userId, 'first');
    const preview = batchPreview(facts!, deps);
    expect(preview?.text).toContain('Your page: https://app.example/c/');
    expect(preview?.text).toContain("Don't email me again");
    items.push({ ...preview!, exclude: id === excluded });
  }
  await saveDetails(changed!, rep.userId, { prospect_name: 'Tom Updated' });
  const result = await reviewBatch(deps, rep.userId, items, async (target, snapshot) => {
    if (target.sessionId === broken) throw new Error('fake transient failure');
    return rpc('autopilot_batch_review', {
      p_session_id: target.sessionId,
      p_user_id: rep.userId,
      p_version: target.version,
      p_snapshot: snapshot,
      p_exclude: target.exclude ?? false,
    });
  });
  expect(result.approved.map(({ sessionId }) => sessionId)).toEqual([good]);
  expect(result.skipped).toEqual([changed, broken]);
  await rawPlan(good!);
  await rawPlan(changed!);
  expect(await row(good!)).toMatchObject({ state: 'planned' });
  expect(await row(excluded!)).toMatchObject({ state: 'held', rep_hold: true });
  expect(await row(changed!)).toMatchObject({ state: 'held', batch_review_required: true });
});

it.each([
  [
    'unseen scan address',
    'Tom Smith',
    'BuildRite Plant Ltd',
    'tom@buildrite.co.uk',
    false,
    'unconfirmed_address',
  ],
  [
    'personal mailbox',
    'Tom Smith',
    'BuildRite Plant Ltd',
    'tom@gmail.com',
    true,
    'personal_address',
  ],
  [
    'role mailbox',
    'Tom Smith',
    'BuildRite Plant Ltd',
    'hello@buildrite.co.uk',
    true,
    'doubtful_name',
  ],
  [
    'possible sole trader',
    'Tom Smith',
    'Smith Installations',
    'tom@smithinstallations.test',
    true,
    'unknown_address',
  ],
])(
  'keeps a %s out of Autopilot sends and batch approval when the address is unsuitable',
  async (_label, name, company, email, reviewed, reason) => {
    const id = await meet();
    await db.query('select save_reviewed_session_details($1,$2,$3,false)', [
      id,
      rep.userId,
      JSON.stringify({
        prospect_name: name,
        prospect_company: company,
        prospect_email: email,
        capture_email_reviewed: reviewed,
        problems: ['Hiring'],
      }),
    ]);
    await rawPlan(id);
    expect(await row(id)).toMatchObject({ state: 'held', reason });
    const facts = (await store.facts(id, rep.userId, 'first'))!;
    // The unseen work address can be reviewed in the list. The riskier kinds need their own step.
    expect(Boolean(batchPreview(facts, makeDeps()))).toBe(reason === 'unconfirmed_address');
  },
);

it('uses an accepted finder work address as confirmed at plan and dispatch', async () => {
  const id = await meet(rep, { prospect_email: null });
  await db.query(
    "insert into lead_email_finder(session_id, user_id, status, email) values ($1,$2,'found','tom.finder@buildrite.co.uk')",
    [id, rep.userId],
  );
  await rawPlan(id);
  expect(await row(id)).toMatchObject({ state: 'held', reason: 'no_email' });
  await db.query("update lead_email_finder set status='accepted' where session_id=$1", [id]);
  const facts = await store.facts(id, rep.userId, 'first');
  expect(facts?.session).toMatchObject({ rep_email_reviewed: true });
  await rawPlan(id);
  expect(await row(id)).toMatchObject({ state: 'planned', to_email: 'tom.finder@buildrite.co.uk' });
  await dueNow(id);
  expect(await send(id)).toEqual({ kind: 'done', result: 'sent' });
});

describe('email protections', () => {
  async function typoCorrection(id: string, userId = rep.userId) {
    await rawPlan(id, 'first', userId);
    const held = await row(id);
    expect(held).toMatchObject({ state: 'held', reason: 'check_email' });
    return {
      p_session_id: id,
      p_user_id: userId,
      p_kind: 'first',
      p_version: held.version,
      p_old: held.to_email,
      p_new: 'tom.smith@buildrite.com',
    };
  }

  it('batch approves a corrected work address after masking the old visitor submission', async () => {
    const typo = 'tom.smith@buildrite.con';
    const id = await meet(rep, { prospect_email: typo });
    await db.query(
      'update public.sessions set prospect_submitted_email = $2, prospect_consent_at = now() where id = $1',
      [id, typo],
    );
    const correction = await typoCorrection(id);
    expect(await rpc('autopilot_correct_address', correction)).toBe('ok');
    await rawPlan(id);
    const deps = makeDeps();
    const facts = (await store.facts(id, rep.userId, 'first'))!;
    expect(facts.session.prospect_submitted_email).toBeNull();
    const preview = batchPreview(facts, deps);
    expect(preview?.email).toBe(correction.p_new);
    const result = await reviewBatch(deps, rep.userId, [preview!], (target, snapshot) =>
      rpc('autopilot_batch_review', {
        p_session_id: target.sessionId,
        p_user_id: rep.userId,
        p_version: target.version,
        p_snapshot: snapshot,
        p_exclude: false,
      }),
    );
    expect(result.approved.map(({ sessionId }) => sessionId)).toEqual([id]);
    expect(result.skipped).toEqual([]);
  });

  it('corrects an offer-only card lead without requiring a topic', async () => {
    const fixture = await seedFixture(db, { cards: 1 });
    const { userId } = fixture;
    await connect(userId);
    const id = await meet(fixture, { prospect_email: 'tom.smith@buildrite.con' });
    await db.query(
      "update public.sessions set problems = '{}', details_completed_at = null where id = $1",
      [id],
    );
    await db.query(
      "insert into public.playbook_entries(user_id, problem, headline, is_default) values ($1, 'Scheduling', 'Get Fridays back', true)",
      [userId],
    );
    expect((await store.facts(id, userId, 'first'))?.offer?.headline).toBe('Get Fridays back');
    const correction = await typoCorrection(id, userId);
    expect(await rpc('autopilot_correct_address', correction)).toBe('ok');
    expect(
      await one(
        'select prospect_email, problems, details_completed_at from sessions where id = $1',
        [id],
      ),
    ).toEqual({
      prospect_email: correction.p_new,
      problems: [],
      details_completed_at: null,
    });
  });

  it('keeps queued enrichment and records one revision, edit and replan per correction', async () => {
    const id = await meet(rep, { prospect_email: 'tom.smith@buildrite.con' });
    await db.query(
      'select save_session_details(id, user_id, to_jsonb(s), true) from sessions s where id = $1',
      [id],
    );
    const correction = await typoCorrection(id);
    const counts = () =>
      one<{ edits: number; plans: number }>(
        `select
        (select count(*)::int from session_events where session_id = $1::uuid and type = 'details_saved') as edits,
        (select count(*)::int from jobs where type = 'autopilot_plan' and payload->>'session_id' = $1::text) as plans`,
        [id],
      );
    const before = await counts();
    const enrich = await one(
      "select id, status, run_after, last_error from jobs where type = 'enrich' and session_id = $1",
      [id],
    );
    expect(await rpc('autopilot_correct_address', correction)).toBe('ok');
    expect(await rpc('autopilot_correct_address', correction)).toBe('changed');
    expect.soft(await counts()).toEqual({ edits: before.edits + 1, plans: before.plans + 1 });
    expect(
      await one(
        "select id, status, run_after, last_error from jobs where type = 'enrich' and session_id = $1",
        [id],
      ),
    ).toEqual(enrich);
    expect(
      await one(
        'select details_revision, enrichment_status, enrichment_last_error from sessions where id = $1',
        [id],
      ),
    ).toEqual({ details_revision: 3, enrichment_status: 'queued', enrichment_last_error: null });
    expect(
      await one(
        "select payload from claim_jobs('test-worker', 1, array['enrich']) where session_id = $1",
        [id],
      ),
    ).toEqual({ payload: { details_revision: 3 } });
  });

  it('corrects a mistyped page contact without transferring consent or clearing suppression', async () => {
    const old = 'tom.smith@gmial.com';
    const corrected = 'tom.smith@gmail.com';
    const id = await meet(rep, { prospect_email: old, memorable_info: 'Met by the demo' });
    const code = await store.ensurePage(id, rep.userId);
    const visitProof = 'c'.repeat(64);
    await db.query(
      `update public.sessions set prospect_visit_token_hash = $2,
         capture_email_reviewed = true, capture_email_shared_at = now() where id = $1`,
      [id, visitProof],
    );
    expect(
      await rpc('save_page_contact', {
        p_code: code,
        p_user_id: rep.userId,
        p_session_id: id,
        p_answer_token_hash: 'a'.repeat(64),
        p_visit_token_hash: visitProof,
        p_requester_token_hash: null,
        p_screen: false,
        p_contact_value: old,
        p_consent_version: CALLBACK_CONSENT_VERSION,
        p_notify: false,
        p_kind: null,
        p_channel: 'email',
        p_best_time: null,
        p_separate: null,
      }),
    ).toMatchObject({ status: 'saved' });
    expect((await store.facts(id, rep.userId, 'first'))?.session.callback_requested).toBe(true);
    const checkDomain = vi.fn(async () => 'accepts' as const);
    await rawPlan(id, 'first', rep.userId, makeDeps({ checkDomain }));
    const held = await row(id);
    expect(held).toMatchObject({ state: 'held', reason: 'check_email', to_email: old });
    expect(checkDomain).not.toHaveBeenCalled();
    const correction = {
      p_session_id: id,
      p_user_id: rep.userId,
      p_kind: 'first',
      p_version: held.version,
      p_old: old,
      p_new: corrected,
    };
    expect(await rpc('autopilot_correct_address', { ...correction, p_user_id: other.userId })).toBe(
      'gone',
    );
    expect(await rpc('autopilot_correct_address', { ...correction, p_version: 5000 })).toBe(
      'changed',
    );
    await rpc('autopilot_opt_out', {
      p_user_id: rep.userId,
      p_address_hash: held.to_hash,
      p_address_only: true,
    });
    expect(await rpc('autopilot_correct_address', correction)).toBe('ok');
    expect(
      await one(
        `select prospect_email, prospect_submitted_email, memorable_info, details_revision,
           prospect_consent_at is not null as has_consent, capture_email_reviewed, capture_email_shared_at
         from public.sessions where id = $1`,
        [id],
      ),
    ).toEqual({
      prospect_email: corrected,
      prospect_submitted_email: old,
      memorable_info: 'Met by the demo',
      details_revision: 2,
      has_consent: true,
      capture_email_reviewed: false,
      capture_email_shared_at: null,
    });
    expect(await store.facts(id, rep.userId, 'first')).toMatchObject({
      do_not_contact: 'opted_out',
      session: { prospect_consent_at: null, callback_requested: false },
    });
    await rawPlan(id, 'first', rep.userId, makeDeps({ checkDomain }));
    expect(checkDomain).not.toHaveBeenCalled();
    expect(await row(id)).toMatchObject({ state: 'stopped', reason: 'opted_out' });
  });

  it('holds a domain without mail and waits before planning when DNS is temporarily unavailable', async () => {
    const id = await meet();
    await rawPlan(id, 'first', rep.userId, makeDeps({ checkDomain: async () => 'no_mail' }));
    expect(await row(id)).toMatchObject({ state: 'held', reason: 'check_email' });

    const next = await meet(rep, { prospect_email: 'tom.valid@buildrite.co.uk' });
    await db.query(
      'update public.sessions set prospect_submitted_email = prospect_email, prospect_consent_at = now() where id = $1',
      [next],
    );
    expect(await rawPlan(next, 'first', rep.userId, makeDeps({ checkDomain: undefined }))).toEqual({
      kind: 'wait',
    });
    const checkDomain = vi.fn(async () => 'unknown' as const);
    const handler = createAutopilotPlanHandler(makeDeps({ checkDomain }));
    const job = await one<Parameters<typeof handler>[0]['job']>(
      "select * from public.jobs where type = 'autopilot_plan' and payload->>'session_id' = $1 order by run_after desc limit 1",
      [next],
    );
    const defer = vi.fn((): never => {
      throw new Error('deferred');
    });
    const context = {
      job,
      defer,
      step: async (name, _estimate, run) => {
        const result = await run();
        job.steps = { [name]: result };
        return result;
      },
    } satisfies Parameters<typeof handler>[0];
    await expect(handler(context)).rejects.toThrow('deferred');
    expect(defer).toHaveBeenCalledWith(120);
    expect(await row(next)).toBeUndefined();
    await handler(context);
    expect(checkDomain.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(await row(next)).toMatchObject({ state: 'planned', reason: null });
    await dueNow(next);
    expect(await send(next)).toEqual({ kind: 'done', result: 'sent' });
  });

  it('enqueues sender DNS on a real mailbox connection, without making it a send gate', async () => {
    const { connectionId } = await one<{ connectionId: string }>(
      'update public.mailbox_connections set provider=\'google\', connection_id=gen_random_uuid(), sender_auth=\'{ "spf": false, "dmarc": false }\'::jsonb where user_id = $1 returning connection_id as "connectionId"',
      [rep.userId],
    );
    try {
      expect(
        await one(
          "select count(*)::int as jobs from public.jobs where user_id = $1 and type = 'autopilot_sender_check' and payload->>'connection_id' = $2",
          [rep.userId, connectionId],
        ),
      ).toEqual({ jobs: 1 });
      await db.query(
        'update public.mailbox_connections set access_expires_at = now() where user_id = $1',
        [rep.userId],
      );
      expect(
        await one(
          "select count(*)::int as jobs from public.jobs where user_id = $1 and type = 'autopilot_sender_check' and payload->>'connection_id' = $2",
          [rep.userId, connectionId],
        ),
      ).toEqual({ jobs: 1 });
      await sentFirst();
    } finally {
      await db.query(
        "update public.mailbox_connections set provider = 'fake', sender_auth = null where user_id = $1",
        [rep.userId],
      );
    }
  });

  it.each(['dead', 'backoff', 'dns_retry', 'stale worker', 'inactive', 'erased'])(
    'does not pace a due send behind an older planned row with %s',
    async (blocker) => {
      const old = await meet();
      const ready = await meet();
      await db.query(
        "update public.sessions set registered_at = now() - interval '5 minutes' where id = $1",
        [old],
      );
      for (const id of [old, ready]) {
        await plan(id);
        await dueNow(id);
      }
      const older = await row(old);
      await db.query(
        `update public.jobs set run_after = now() + case
            when $3 in ('backoff', 'dns_retry') then interval '2 minutes' else interval '-1 minute' end,
          status = case when $3 = 'dead' then 'dead'
                        when $3 = 'stale worker' then 'running' else 'queued' end,
          locked_at = case when $3 = 'stale worker' then now() - interval '11 minutes' end,
          locked_by = case when $3 = 'stale worker' then 'expired-worker' end,
          steps = case when $3 = 'dns_retry' then '{"retriedDns":true}'::jsonb else '{}'::jsonb end
         where type = 'autopilot_send' and payload @> jsonb_build_object('send_id', $1::uuid, 'version', $2::int)`,
        [older.id, older.version, blocker],
      );
      if (blocker === 'inactive' || blocker === 'erased') {
        // Simulate a leftover plan even though the normal session trigger stops it.
        await db.exec('alter table public.sessions disable trigger sessions_autopilot');
        try {
          await db.query(
            blocker === 'inactive'
              ? "update public.sessions set status = 'voided' where id = $1"
              : 'update public.sessions set erasure_requested_at = now() where id = $1',
            [old],
          );
        } finally {
          await db.exec('alter table public.sessions enable trigger sessions_autopilot');
        }
      }
      expect(await send(ready)).toEqual({ kind: 'done', result: 'sent' });
      expect(mails()).toBe(1);
    },
  );

  it('allows only the oldest due meeting into the last slot and rolls overflow to the next allowed day', async () => {
    const old = await meet();
    const middle = await meet();
    const newest = await meet();
    for (const [index, id] of [old, middle, newest].entries()) {
      await db.query(
        'update public.sessions set registered_at = now() - make_interval(mins => $2) where id = $1',
        [id, 3 - index],
      );
      await plan(id);
      await dueNow(id);
    }
    const clockBefore = Date.now();
    vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
    try {
      for (const id of [old, middle, newest]) await dueNow(id);
      // The 40th is available, even though another attempt is one second outside the rolling window.
      await db.query(
        `insert into public.autopilot_dispatches(attempt_id, user_id, mailbox_key, dispatched_at, finished_at)
         select gen_random_uuid(), $1, public.autopilot_address_hash($1, address),
                clock_timestamp() - age, clock_timestamp() - age
           from public.mailbox_connections,
                unnest(array[interval '24 hours 1 second'] || array_fill(interval '2 hours', array[39])) age
          where user_id = $1`,
        [rep.userId],
      );
      await Promise.all([send(newest), send(middle), send(old)]);
      expect(mails()).toBe(1);
      expect((await row(old)).state).toBe('sent');
      expect(await send(middle)).toEqual({ kind: 'wait', seconds: 45 });
      await pastPacingWindow();
      expect(await Promise.all([send(newest), send(middle)])).toEqual([
        { kind: 'done', result: 'daily_limit' },
        { kind: 'done', result: 'daily_limit' },
      ]);
      for (const id of [middle, newest]) {
        const waiting = await row(id);
        expect(waiting).toMatchObject({ state: 'planned', limit_deferred: true });
        expect(new Date(waiting.due_at!).toISOString().slice(0, 10)).toBe('2026-12-28');
        expect(
          await one(
            "select count(*)::int as jobs from public.jobs where payload->>'send_id' = $1 and (payload->>'version')::int = $2 and run_after = $3",
            [waiting.id, waiting.version, waiting.due_at],
          ),
        ).toEqual({ jobs: 1 });
      }
      // Friday is Christmas. Once Monday's slot opens, the same order still applies.
      vi.setSystemTime(new Date(new Date((await row(middle)).due_at!).getTime() + 1000));
      expect(await send(newest)).toEqual({ kind: 'wait', seconds: 45 });
      expect(await send(middle)).toEqual({ kind: 'done', result: 'sent' });
      expect(await send(newest)).toEqual({ kind: 'wait', seconds: 45 });
      await pastPacingWindow();
      expect(await send(newest)).toEqual({ kind: 'done', result: 'sent' });
    } finally {
      vi.setSystemTime(clockBefore);
    }
  });

  it('blocks a bounced address and pauses on three of the last twenty, with a fresh count on resume', async () => {
    const tester = await seedFixture(db, { cards: 24 });
    await connect(tester.userId);
    const ids: string[] = [];
    for (let index = 0; index < 22; index++) {
      const email = `tom.smith${index}@bounce.example`;
      const id = await meet(tester, { prospect_email: email });
      ids.push(id);
      await db.query(
        `insert into public.autopilot_sends(session_id, user_id, kind, state, sent_at, to_email, to_hash)
         values ($1, $2, 'first', 'sent', now() - make_interval(mins => $3), $4, public.autopilot_address_hash($2, $4))`,
        [id, tester.userId, index, email],
      );
    }
    const bounce = (index: number, userId = tester.userId) =>
      rpc('autopilot_record_signal', {
        p_session_id: ids[index],
        p_user_id: userId,
        p_signal: 'bounced',
        p_kind: 'first',
        p_version: 1,
      });
    const paused = () =>
      one('select bounce_paused from public.autopilot_settings where user_id = $1', [
        tester.userId,
      ]);
    expect(await bounce(0, other.userId)).toBe(false);
    for (const index of [20, 21, 0, 1, 1]) expect(await bounce(index)).toBe(true);
    expect(await paused()).toEqual({ bounce_paused: false });
    expect(await bounce(2)).toBe(true);
    expect(await paused()).toEqual({ bounce_paused: true });
    expect(await row(ids[0]!)).toMatchObject({ state: 'sent', reason: 'bounced' });
    const twin = await meet(tester, { prospect_email: 'TOM.SMITH0@bounce.example' });
    const facts = await store.facts(twin, tester.userId, 'first');
    expect(facts?.do_not_contact).toBe('bounced');
    await rpc('autopilot_save_settings', {
      p_user_id: tester.userId,
      p_enabled: null,
      p_send_minute: null,
      p_paused: false,
    });
    expect(await bounce(2)).toBe(true);
    expect(await bounce(3)).toBe(true);
    expect(await bounce(4)).toBe(true);
    expect(await paused()).toEqual({ bounce_paused: false });
    expect(await plan(twin, 'first', tester.userId)).toEqual({ kind: 'none' });
    expect(await bounce(5)).toBe(true);
    expect(await paused()).toEqual({ bounce_paused: true });
  });
});
