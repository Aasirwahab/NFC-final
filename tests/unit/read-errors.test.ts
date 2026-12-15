import { afterEach, describe, expect, it, vi } from 'vitest';

// A chainable stand-in for the Supabase query builder. Every table resolves to the
// scripted { data, error }; unscripted tables resolve to a missing row.
type Result = { data: unknown; error: { message: string } | null; count?: number };
let tables: Record<string, Result> = {};
let userResult: { data: { user: { email: string } | null }; error: { message: string } | null };

function builder(table: string) {
  let result = tables[table] ?? { data: null, error: null };
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'order', 'is', 'range']) b[m] = () => b;
  b.not = (column: string, operator: string, value: unknown) => {
    if (operator === 'is' && value === null && Array.isArray(result.data)) {
      result = { ...result, data: result.data.filter((row) => row[column] != null) };
    }
    return b;
  };
  b.maybeSingle = () => Promise.resolve(result);
  b.then = (resolve: (r: Result) => unknown) => Promise.resolve(result).then(resolve);
  return b;
}

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: builder,
    rpc: (name: string) => Promise.resolve(tables[name] ?? { data: 0, error: null }),
    auth: { admin: { getUserById: async () => userResult } },
  }),
}));
// Approval (T-027) is tested in rep-approval.test.ts; here every rep is approved.
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'rep-1' }) }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://x.test' } }));
vi.mock('@/lib/email/mailer', () => ({ sendEmail: async () => 'sent' }));

import { productionFollowupDeps } from '@/lib/followup/deps';
import { productionNotifyTapDeps } from '@/lib/notify/deps';
import { productionEventDigestDeps } from '@/lib/notify/digest-deps';
import { DbReadError } from '@/lib/db/read';
import { resolveCode, contactForCode } from '@/lib/db/landing';
import { GET as exportLeads } from '@/app/api/events/[id]/export/route';

const blip = { message: 'connection reset' };
const ok = (data: unknown): Result => ({ data, error: null });
const failed: Result = { data: null, error: blip };
const SESSION_ROW = {
  status: 'active',
  user_id: 'u',
  event_id: 'e',
  prospect_name: 'Tom',
  prospect_company: null,
  problems: [],
  custom_problems: null,
};

afterEach(() => {
  tables = {};
  userResult = { data: { user: { email: 'a@b.test' } }, error: null };
  vi.restoreAllMocks();
});
userResult = { data: { user: { email: 'a@b.test' } }, error: null };

describe('follow-up and alert jobs: a failed read throws so the queue retries', () => {
  it('follow-up: a session read error throws; a missing session is still null', async () => {
    tables = { sessions: failed };
    await expect(productionFollowupDeps().load('s')).rejects.toBeInstanceOf(DbReadError);
    tables = { sessions: ok(null) };
    await expect(productionFollowupDeps().load('s')).resolves.toBeNull();
  });

  it('follow-up: a profile read error throws instead of signing as "the team"', async () => {
    tables = { sessions: ok({ ...SESSION_ROW, prospect_email: null }), profiles: failed };
    await expect(productionFollowupDeps().load('s')).rejects.toBeInstanceOf(DbReadError);
  });

  it('tap alert: session, profile and user read errors throw; missing session is null', async () => {
    tables = { sessions: failed };
    await expect(productionNotifyTapDeps().load('s')).rejects.toBeInstanceOf(DbReadError);
    tables = { sessions: ok(SESSION_ROW), events: failed };
    await expect(productionNotifyTapDeps().load('s')).rejects.toBeInstanceOf(DbReadError);
    tables = { sessions: ok(SESSION_ROW) };
    userResult = { data: { user: null }, error: blip };
    await expect(productionNotifyTapDeps().load('s')).rejects.toBeInstanceOf(DbReadError);
    userResult = { data: { user: { email: 'a@b.test' } }, error: null };
    tables = { sessions: ok(null) };
    await expect(productionNotifyTapDeps().load('s')).resolves.toBeNull();
  });

  it('tap alert: all reads fine gives the data', async () => {
    tables = { sessions: ok(SESSION_ROW), profiles: ok({ full_name: 'Zaid Z' }) };
    const data = await productionNotifyTapDeps().load('s');
    expect(data?.to).toBe('a@b.test');
    expect(data?.repFirstName).toBe('Zaid');
  });

  it('event digest: event, sessions and bookings read errors throw; missing event is null', async () => {
    const deps = productionEventDigestDeps();
    tables = { events: failed };
    await expect(deps.load('e', 'u')).rejects.toBeInstanceOf(DbReadError);
    tables = { events: ok({ name: 'Expo' }), sessions: failed };
    await expect(deps.load('e', 'u')).rejects.toBeInstanceOf(DbReadError);
    tables = {
      events: ok({ name: 'Expo' }),
      sessions: ok([
        { id: 's1', card_id: 'c1', first_viewed_at: null, details_completed_at: null },
      ]),
      count_booked_sessions: failed,
    };
    await expect(deps.load('e', 'u')).rejects.toBeInstanceOf(DbReadError);
    // The count comes from the database, which counts distinct booked leads.
    tables = {
      events: ok({ name: 'Expo' }),
      sessions: ok([{ ...SESSION_ROW, id: 's1', card_id: 'c1' }]),
      count_booked_sessions: ok(1),
    };
    await expect(deps.load('e', 'u')).resolves.toMatchObject({ booked: 1 });
    tables = { events: ok(null) };
    await expect(deps.load('e', 'u')).resolves.toBeNull();
  });

  it('event digest: excludes card-free leads from handed-out totals and the card list', async () => {
    tables = {
      events: ok({ name: 'Expo' }),
      sessions: ok([
        { ...SESSION_ROW, id: 's1', card_id: 'c1', event_sequence_number: 3, colour_tag: 'red' },
        { ...SESSION_ROW, id: 's2', card_id: null, event_sequence_number: 4, prospect_name: 'Ana' },
      ]),
    };
    await expect(productionEventDigestDeps().load('e', 'u')).resolves.toMatchObject({
      handedOut: 1,
      needsDetails: [{ sequence: 3, colour: 'red', firstName: 'Tom' }],
    });
  });
});

describe('the prospect page: a failed read is temporary, not "not found"', () => {
  const card = { id: 'c1', user_id: 'u', status: 'assigned', written_at: null, verified_at: null };

  it('a session read error is unavailable (the normal temporary state)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = { cards: ok(card), sessions: failed };
    await expect(resolveCode('ABCDEFGH', null)).resolves.toEqual({ audience: 'unavailable' });
  });

  it('a rep-side session read error is unavailable too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = { cards: ok(card), sessions: failed };
    await expect(resolveCode('ABCDEFGH', 'u')).resolves.toEqual({ audience: 'unavailable' });
  });

  it('a card read error stays unavailable; no card is still missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = { cards: failed };
    await expect(resolveCode('ABCDEFGH', null)).resolves.toEqual({ audience: 'unavailable' });
    tables = { cards: ok(null) };
    await expect(resolveCode('ABCDEFGH', null)).resolves.toEqual({ audience: 'missing' });
  });

  it('the contact card throws on a failed read and is null for a missing card', async () => {
    tables = { cards: failed };
    await expect(contactForCode('ABCDEFGH')).rejects.toBeInstanceOf(DbReadError);
    tables = { cards: ok(null) };
    await expect(contactForCode('ABCDEFGH')).resolves.toBeNull();
  });
});

describe('the event leads CSV export fails loudly', () => {
  const call = () =>
    exportLeads(new Request('https://x.test/api/events/e1/export'), {
      params: Promise.resolve({ id: '44444444-4444-4444-8444-444444444444' }),
    });

  it('answers 500, not a partial file, when the sessions read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = { events: ok({ id: 'e1', name: 'Expo' }), sessions: failed };
    expect((await call()).status).toBe(500);
  });

  it('answers 500 when the bookings read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = {
      events: ok({ id: 'e1', name: 'Expo' }),
      sessions: ok([{ id: 's1', event_sequence_number: 1 }]),
      bookings: failed,
    };
    expect((await call()).status).toBe(500);
  });

  it('answers 500 when the event read fails, 404 when the event is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    tables = { events: failed };
    expect((await call()).status).toBe(500);
    tables = { events: ok(null) };
    expect((await call()).status).toBe(404);
  });

  it('still returns the CSV when every read succeeds', async () => {
    tables = { events: ok({ id: 'e1', name: 'Expo' }), sessions: ok([]) };
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
  });
});

describe('the job queue retries a failed read instead of completing the job', () => {
  it('a DbReadError from the handler schedules a retry; nothing is completed', async () => {
    const { runNext } = await import('@/lib/jobs/runner');
    const { createBudget } = await import('@/lib/jobs/budget');
    const { createFollowupHandler } = await import('@/lib/followup/handler');
    tables = { sessions: failed };
    const calls: string[] = [];
    const job = { id: 'j1', type: 'followup', session_id: 's1', attempts: 1, steps: {} };
    const store = {
      claim: async () => job,
      complete: async () => (calls.push('complete'), true),
      fail: async (_i: string, _w: string, _m: string, retryIn: number | null) => (
        calls.push(`fail:${retryIn}`),
        'queued'
      ),
    };
    const handler = createFollowupHandler(productionFollowupDeps());
    const outcome = await runNext({
      store: store as never,
      handlers: { followup: handler } as never,
      worker: 'w',
      budget: createBudget(60_000),
      random: () => 0.5,
      alert: () => undefined,
    });
    expect(outcome.kind).toBe('retrying');
    expect(calls.some((c) => c === 'complete')).toBe(false);
    expect(calls[0]).toMatch(/^fail:\d+/);
  });
});
