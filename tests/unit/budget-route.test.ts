import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  staff: null as null | { userId: string },
  issueBatch: vi.fn(),
}));
// Approval (T-027) is tested in rep-approval.test.ts; here every rep is approved.
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/auth/staff', () => ({ getStaff: async () => mocks.staff }));
vi.mock('@/lib/cards/issue-batch', () => ({ issueBatch: mocks.issueBatch }));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: mocks.limit }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { POST } from '@/app/api/cards/batch/route';

function call(size: number) {
  return POST(
    new Request('http://localhost/api/cards/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ size }),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.staff = null;
  mocks.limit.mockResolvedValue({ allowed: true, degraded: false, remaining: 4, retryAfter: 0 });
  mocks.issueBatch.mockResolvedValue({ batch: { id: 'b1' }, codes: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/cards/batch budgets', () => {
  it('returns the 429 when the daily budget is spent, and issues nothing', async () => {
    mocks.limit.mockResolvedValue({
      allowed: false,
      degraded: false,
      remaining: 0,
      retryAfter: 60,
    });
    const response = await call(50);
    expect(response.status).toBe(429);
    expect((await response.json()).error).toBe('daily_limit');
    expect(mocks.issueBatch).not.toHaveBeenCalled();
    expect(mocks.limit).toHaveBeenCalledWith('cardBatch', 'u1', 5);
  });

  it('caps a non-staff batch at 100 without spending the budget', async () => {
    const response = await call(101);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('batch_too_large');
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.issueBatch).not.toHaveBeenCalled();
  });

  it('lets staff issue a large batch, exempt from the budget', async () => {
    mocks.staff = { userId: 'u1' };
    const response = await call(500);
    expect(response.status).toBe(201);
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it('lets a batch through when the budget store is down (not spend), but a spend budget still fails closed', async () => {
    mocks.limit.mockResolvedValue({ allowed: false, degraded: true, remaining: 0, retryAfter: 30 });
    const response = await call(10);
    expect(response.status).toBe(201);
    expect(mocks.issueBatch).toHaveBeenCalled();
    const { spendDailyBudget } = await import('@/lib/security/budget');
    const spend = await spendDailyBudget('u1', 'enrichment');
    expect(spend?.status).toBe(503);
  });
});
