import { beforeEach, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const m = vi.hoisted(() => ({ disabled: false, rpc: vi.fn(), budget: vi.fn() }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => m.disabled }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc }) }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: m.budget }));
vi.mock('@/lib/db/rep', () => ({
  liveRepSession: async () => ({
    id: ID,
    details_completed_at: '2026-12-08T10:00:00Z',
    problems: ['Delivery delays'],
  }),
}));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: async () => undefined }));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: () => undefined,
}));

import { POST } from '@/app/api/sessions/[id]/re-enrich/route';

const call = () =>
  POST(
    new Request('http://localhost/api/sessions/x/re-enrich', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
    { params: Promise.resolve({ id: ID }) },
  );

beforeEach(() => {
  vi.resetAllMocks();
  m.disabled = false;
  m.budget.mockResolvedValue(null);
  m.rpc.mockResolvedValue({ data: { id: ID }, error: null });
});

it('queues nothing, and spends no budget, when no pitch model is configured', async () => {
  m.disabled = true;
  expect((await call()).status).toBe(409);
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.budget).not.toHaveBeenCalled();
});

it('regenerates as before when a model is configured', async () => {
  expect((await call()).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith(
    'requeue_enrichment',
    expect.objectContaining({ p_session_id: ID }),
  );
});
