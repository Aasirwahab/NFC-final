import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A chainable stand-in for the Supabase query builder: every table resolves to its
// scripted result; an unscripted table is a missing row.
type Result = { data: unknown; error: { message: string } | null; count?: number | null };
type Scripted = Result | (() => Result);
let tables: Record<string, Scripted> = {};
let rpcCalls: string[] = [];
const sent = vi.fn();
const miss = vi.fn();
const rep = { current: null as { userId: string } | null };

function builder(table: string) {
  const scripted = tables[table];
  const result = (typeof scripted === 'function' ? scripted() : scripted) ?? {
    data: null,
    error: null,
  };
  const b: Record<string, unknown> = {};
  for (const m of [
    'select',
    'eq',
    'in',
    'order',
    'gte',
    'is',
    'not',
    'limit',
    'update',
    'insert',
  ]) {
    b[m] = () => b;
  }
  b.maybeSingle = () => Promise.resolve(result);
  b.then = (resolve: (r: Result) => unknown) => Promise.resolve(result).then(resolve);
  return b;
}

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: builder,
    rpc: async (name: string) => {
      rpcCalls.push(name);
      return { data: null, error: null };
    },
    auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
  }),
}));
// Approval (T-027) is tested in rep-approval.test.ts; here every rep is approved.
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => rep.current }));
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://x.test', CHAT_ENABLED: true },
}));
vi.mock('@/lib/email/mailer', () => ({
  sendEmail: (...args: unknown[]) => sent(...args),
  emailConfigured: () => true,
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'user-agent': 'Mozilla/5.0 (iPhone)' }),
  cookies: async () => ({
    get: (name: string) => (name === 'prospect_answers' ? { value: 'c'.repeat(64) } : undefined),
  }),
}));
vi.mock('@/lib/security/rate-limit', () => ({
  readStrikes: async () => 0,
  addStrike: async () => 0,
  clientIp: () => '127.0.0.1',
  checkRateLimit: async (name: string) => {
    if (name === 'landingMiss') miss();
    return { allowed: true };
  },
}));
vi.mock('@/lib/security/once', () => ({ claimOnce: async () => true }));

import { productionNotifyTapDeps } from '@/lib/notify/deps';
import { productionEventDigestDeps } from '@/lib/notify/digest-deps';
import { createNotifyTapHandler } from '@/lib/notify/tap';
import { createEventDigestHandler } from '@/lib/notify/digest';
import { createBudget } from '@/lib/jobs/budget';
import { runNext } from '@/lib/jobs/runner';
import { previewForRep, resolveCode, pageGate } from '@/lib/db/landing';
import { recordLandingEvent } from '@/lib/landing/record-event';
import { GET as batchExport } from '@/app/api/cards/batch/[id]/export/route';
import { GET as status } from '@/app/api/landing/[code]/status/route';
import { POST as remove } from '@/app/api/landing/[code]/remove/route';
import { POST as email } from '@/app/api/landing/[code]/email/route';
import { GET as contact } from '@/app/c/[code]/contact/route';

const blip = { message: 'connection reset' };
const ok = (data: unknown, extra: Partial<Result> = {}): Result => ({
  data,
  error: null,
  ...extra,
});
const failed: Result = { data: null, error: blip };
const CARD = { id: 'c1', user_id: 'u', status: 'assigned', written_at: null, verified_at: null };
const SESSION = {
  prospect_answer_token_hash: createHash('sha256').update('c'.repeat(64)).digest('hex'),
  id: 's1',
  user_id: 'u',
  event_id: 'e',
  card_id: 'c1',
  details_completed_at: '2026-12-01T10:00:00Z',
  problems: ['Idle machines'],
  prospect_name: 'Tom',
  enrichment_status: 'completed',
  rep_pitch: null,
};
const CODE = 'ABCDEFGH';
const ctx = { params: Promise.resolve({ code: CODE }) };

beforeEach(() => {
  tables = {};
  rpcCalls = [];
  rep.current = { userId: 'rep-1' };
  sent.mockReset();
  miss.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('jobs: a failed read means no email and a scheduled retry', () => {
  async function run(handler: ReturnType<typeof createNotifyTapHandler>, job: object) {
    const calls: string[] = [];
    const store = {
      claim: async () => ({ id: 'j', attempts: 1, steps: {}, ...job }),
      complete: async () => (calls.push('complete'), true),
      fail: async (_i: string, _w: string, _m: string, retryIn: number | null) => (
        calls.push(`fail:${retryIn}`),
        'queued'
      ),
    };
    const outcome = await runNext({
      store: store as never,
      handlers: { t: handler } as never,
      worker: 'w',
      budget: createBudget(60_000),
      random: () => 0.5,
      alert: () => undefined,
    });
    return { outcome, calls };
  }

  it('notify_tap', async () => {
    tables = { sessions: failed };
    const handler = createNotifyTapHandler({ ...productionNotifyTapDeps(), send: sent });
    const { outcome, calls } = await run(handler, { type: 't', session_id: 's1' });
    expect(outcome.kind).toBe('retrying');
    expect(calls).not.toContain('complete');
    expect(sent).not.toHaveBeenCalled();
  });

  it('event_digest', async () => {
    tables = { events: failed };
    const handler = createEventDigestHandler({ ...productionEventDigestDeps(), send: sent });
    const { outcome, calls } = await run(handler, {
      type: 't',
      user_id: 'u',
      payload: { event_id: 'e1', round: 1 },
    });
    expect(outcome.kind).toBe('retrying');
    expect(calls).not.toContain('complete');
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('the batch export fails loudly', () => {
  const call = () =>
    batchExport(new Request('https://x.test/api/cards/batch/b1/export'), {
      params: Promise.resolve({ id: '33333333-3333-4333-8333-333333333333' }),
    });

  it('500 when the batch read fails; 404 when there is no batch', async () => {
    tables = { card_batches: failed };
    expect((await call()).status).toBe(500);
    tables = { card_batches: ok(null) };
    expect((await call()).status).toBe(404);
  });

  it('500 when the cards read fails; the CSV when it works', async () => {
    tables = { card_batches: ok({ id: 'b1', label: 'L', created_at: 'x' }), cards: failed };
    expect((await call()).status).toBe(500);
    tables = { card_batches: ok({ id: 'b1', label: 'L', created_at: 'x' }), cards: ok([]) };
    expect((await call()).status).toBe(200);
  });
});

describe('the page gate and resolveCode', () => {
  it('pageGate: any failed read is unavailable, never missing', async () => {
    tables = { cards: failed };
    expect(await pageGate(CODE)).toEqual({ kind: 'unavailable' });
    tables = { cards: ok(CARD), sessions: failed };
    expect(await pageGate(CODE)).toEqual({ kind: 'unavailable' });
    tables = { cards: ok(CARD), sessions: ok(SESSION), profiles: failed };
    expect(await pageGate(CODE)).toEqual({ kind: 'unavailable' });
    tables = { cards: ok(null) };
    expect(await pageGate(CODE)).toEqual({ kind: 'missing' });
  });

  it.each(['profiles', 'events', 'playbook_entries'])(
    'resolveCode is unavailable when the %s read fails',
    async (t) => {
      tables = {
        cards: ok(CARD),
        sessions: ok(SESSION),
        profiles: ok({ full_name: 'Zaid', review_before_live: false }),
        [t]: failed,
      };
      expect(await resolveCode(CODE, null)).toEqual({ audience: 'unavailable' });
    },
  );

  it('previewForRep throws on a failed read and is null when not found', async () => {
    tables = { sessions: failed };
    await expect(previewForRep('u', 's1')).rejects.toThrow('preview session read failed');
    tables = { sessions: ok(SESSION), cards: failed };
    await expect(previewForRep('u', 's1')).rejects.toThrow('preview card read failed');
    tables = { sessions: ok(null) };
    expect(await previewForRep('u', 's1')).toBeNull();
  });
});

describe('recordLandingEvent', () => {
  it('does not spend the miss budget on a failed read, but does on a real miss', async () => {
    tables = { cards: failed };
    expect((await recordLandingEvent(CODE, 'booking_opened')).status).toBe(200);
    expect(miss).not.toHaveBeenCalled();
    tables = { cards: ok(null) };
    await recordLandingEvent(CODE, 'booking_opened');
    expect(miss).toHaveBeenCalledTimes(1);
  });
});

describe('the status route', () => {
  const get = () => status(new Request('https://x.test'), ctx);

  it('503 status_unavailable on a failed read: no 404, no miss', async () => {
    for (const t of [{ cards: failed }, { cards: ok(CARD), sessions: failed }] as Record<
      string,
      Result
    >[]) {
      tables = t;
      const res = await get();
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe('status_unavailable');
    }
    tables = { cards: ok(CARD), sessions: ok(SESSION), profiles: failed };
    expect((await get()).status).toBe(503);
    expect(miss).not.toHaveBeenCalled();
  });

  it('404 and a miss for an unknown code', async () => {
    tables = { cards: ok(null) };
    expect((await get()).status).toBe(404);
    expect(miss).toHaveBeenCalledTimes(1);
  });
});

describe('the remove route', () => {
  const post = () =>
    remove(
      new Request('https://x.test', { method: 'POST', headers: { origin: 'https://x.test' } }),
      ctx,
    );

  it('500 and no delete when a read fails', async () => {
    tables = { cards: failed };
    expect((await post()).status).toBe(500);
    tables = { cards: ok(CARD), sessions: failed };
    const res = await post();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('internal_error');
    expect(rpcCalls).not.toContain('prospect_remove_session');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain('prospect_remove_failed');
  });

  it('still answers ok without deleting when there is no record', async () => {
    tables = { cards: ok(null) };
    const res = await post();
    expect(await res.json()).toEqual({ ok: true, removed: false });
    expect(rpcCalls).not.toContain('prospect_remove_session');
  });

  it('deletes when the record exists', async () => {
    tables = { cards: ok(CARD), sessions: ok(SESSION) };
    await post();
    expect(rpcCalls).toContain('prospect_remove_session');
  });
});

describe('the email route', () => {
  const post = () =>
    email(
      new Request('https://x.test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'tom@example.com',
          consent: true,
          consentVersion: 'offer-copy-2026-12-24',
        }),
      }),
      ctx,
    );
  const ready = {
    cards: ok(CARD),
    sessions: ok(SESSION),
    profiles: ok({ full_name: 'Zaid', review_before_live: false, contact_email: 'z@x.test' }),
    events: ok({ name: 'Expo' }),
    playbook_entries: ok([{ problem: 'Delivery', headline: 'Faster delivery', is_default: true }]),
  };

  it('503, not a bypass, when the daily count read fails', async () => {
    rep.current = null;
    tables = { ...ready, session_events: { data: null, error: blip, count: null } };
    const res = await post();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('email_unavailable');
    expect(sent).not.toHaveBeenCalled();
  });

  it('503 when the one profile read fails', async () => {
    rep.current = null;
    tables = {
      ...ready,
      session_events: ok(null, { count: 0 }),
    };
    // One profile read serves the page and the reply-to address: failing it is a 503.
    tables.profiles = () => failed;
    const res = await post();
    expect(res.status).toBe(503);
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('the contact route', () => {
  const get = () => contact(new Request('https://x.test'), ctx);

  it('503 with no miss spent on a failed read; 404 and a miss for an unknown card', async () => {
    tables = { cards: failed };
    expect((await get()).status).toBe(503);
    expect(miss).not.toHaveBeenCalled();
    tables = { cards: ok(null) };
    expect((await get()).status).toBe(404);
    expect(miss).toHaveBeenCalledTimes(1);
  });
});
