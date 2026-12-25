import { beforeEach, expect, it, vi } from 'vitest';

/**
 * The paid enrichment routes check the session is the rep's, live and not pending removal
 * before the daily budget is spent (the RPC refuses it again under the row lock).
 */

const ID = '11111111-1111-4111-8111-111111111111';
const m = vi.hoisted(() => ({
  budget: vi.fn(),
  rpc: vi.fn(),
  live: vi.fn(),
  filters: [] as [string, string, unknown][],
}));
vi.mock('@/lib/env', () => ({ env: { TIMINGS_ENABLED: false } }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => false }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: m.budget }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: async () => undefined }));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: () => undefined,
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: m.rpc,
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'is']) {
        q[method] = (column: string, value?: unknown) => {
          if (method === 'is' || method === 'eq') m.filters.push([table, column, value]);
          return q;
        };
      }
      q.maybeSingle = async () => ({ data: m.live(), error: null });
      q.limit = async () => ({ data: [], error: null });
      return q;
    },
  }),
}));

import { POST as reEnrich } from '@/app/api/sessions/[id]/re-enrich/route';
import { POST as website } from '@/app/api/sessions/[id]/website/route';
import { PATCH } from '@/app/api/sessions/[id]/route';

const post = (body: unknown) =>
  new Request('http://localhost/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const params = { params: Promise.resolve({ id: ID }) };
const live = {
  id: ID,
  details_completed_at: '2026-12-08T10:00:00Z',
  problems: ['Delivery delays'],
};

beforeEach(() => {
  vi.resetAllMocks();
  m.filters = [];
  m.budget.mockResolvedValue(null);
  m.rpc.mockResolvedValue({ data: { id: ID }, error: null });
});

it.each([
  ['re-enrich', () => reEnrich(post({}), params)],
  ['website', () => website(post({ website: 'https://example.com' }), params)],
])('%s spends no budget on a session pending removal', async (_name, call) => {
  m.live.mockReturnValue(null);
  expect((await call()).status).toBe(404);
  expect(m.budget).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.filters).toContainEqual(['sessions', 'erasure_requested_at', null]);
  m.live.mockReturnValue(live);
  expect((await call()).status).toBe(200);
  expect(m.budget).toHaveBeenCalledOnce();
});

it('re-enrich refuses a session with no details before spending', async () => {
  m.live.mockReturnValue({ ...live, details_completed_at: null });
  expect((await reEnrich(post({}), params)).status).toBe(409);
  expect(m.budget).not.toHaveBeenCalled();
});

it('PATCH reuses a live job only for a session not pending removal', async () => {
  m.live.mockReturnValue(live);
  await PATCH(
    new Request('http://localhost/x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prospect_name: 'Ana', problems: ['Delivery delays'] }),
    }),
    params,
  );
  expect(m.filters).toContainEqual(['jobs', 'sessions.erasure_requested_at', null]);
});
