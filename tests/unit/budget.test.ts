import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ check: vi.fn(), alert: vi.fn() }));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: mocks.check }));
vi.mock('@/lib/alert', () => ({ alert: mocks.alert }));

import { DAILY_BUDGETS, limitMessage, spendDailyBudget } from '@/lib/security/budget';

const ok = { allowed: true, degraded: false, remaining: 5, retryAfter: 0 };
const spent = { allowed: false, degraded: false, remaining: 0, retryAfter: 3600 };
const down = { allowed: true, degraded: true, remaining: Infinity, retryAfter: 0 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe('spendDailyBudget', () => {
  it('lets work through while under the limit', async () => {
    mocks.check.mockResolvedValue(ok);
    expect(await spendDailyBudget('u1', 'lookups')).toBeNull();
    expect(mocks.check).toHaveBeenCalledWith('lookups', 'u1', DAILY_BUDGETS.lookups.limit);
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it('refuses with a plain 429 and alerts once per user per day', async () => {
    mocks.check
      .mockResolvedValueOnce(spent) // the budget
      .mockResolvedValueOnce(ok) // first refusal claims the alert slot
      .mockResolvedValueOnce(spent) // budget, second try
      .mockResolvedValueOnce({ ...spent }); // alert slot already taken
    const first = await spendDailyBudget('u1', 'cardScan');
    expect(first?.status).toBe(429);
    expect(first?.headers.get('Retry-After')).toBe('3600');
    expect(await first?.json()).toEqual({
      error: 'daily_limit',
      budget: 'cardScan',
      message: 'Daily limit reached for card scans. It resets at midnight UTC.',
    });
    expect(mocks.alert).toHaveBeenCalledTimes(1);
    expect(mocks.alert).toHaveBeenCalledWith('daily_budget_exhausted', {
      budget: 'cardScan',
      limit: DAILY_BUDGETS.cardScan.limit,
      userId: 'u1',
    });

    expect((await spendDailyBudget('u1', 'cardScan'))?.status).toBe(429);
    expect(mocks.alert).toHaveBeenCalledTimes(1);
  });

  it('skips the check entirely for staff', async () => {
    expect(await spendDailyBudget('staff', 'cardBatch', { exempt: true })).toBeNull();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it('fails open when the limiter is down, and alerts (at most once a minute)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    mocks.check.mockResolvedValue(down);
    expect(await spendDailyBudget('u1', 'playbookDraft')).toBeNull();
    expect(await spendDailyBudget('u2', 'playbookDraft')).toBeNull();
    expect(mocks.alert).toHaveBeenCalledTimes(1);
    expect(mocks.alert).toHaveBeenCalledWith('budget_limiter_unavailable', {
      budget: 'playbookDraft',
      failedOpen: true,
    });
    vi.setSystemTime(new Date('2026-12-03T10:01:01Z'));
    await spendDailyBudget('u1', 'playbookDraft');
    expect(mocks.alert).toHaveBeenCalledTimes(2);
  });

  it('words every budget the same way', () => {
    for (const name of Object.keys(DAILY_BUDGETS) as (keyof typeof DAILY_BUDGETS)[]) {
      expect(limitMessage(name)).toMatch(
        /^Daily limit reached for .+\. It resets at midnight UTC\.$/,
      );
    }
  });
});

describe('spendDailyBudget when the limiter is down and denies', () => {
  it('answers 503 instead of letting paid work through, and alerts', async () => {
    mocks.check.mockResolvedValue({ allowed: false, degraded: true, remaining: 0, retryAfter: 30 });
    const response = await spendDailyBudget('u9', 'enrichment');
    expect(response?.status).toBe(503);
    expect(response?.headers.get('Retry-After')).toBe('60');
    expect(await response?.json()).toMatchObject({
      error: 'budget_unavailable',
      budget: 'enrichment',
    });
    expect(mocks.alert).toHaveBeenCalledWith('budget_limiter_unavailable', {
      budget: 'enrichment',
      failedOpen: false,
    });
  });
});

describe('Redis outage', () => {
  const closed = { allowed: false, degraded: true, remaining: 0, retryAfter: 30 };

  it('lets a rep keep scanning on a quarter of the limit per instance, then 429s', async () => {
    mocks.check.mockResolvedValue(closed);
    const cap = Math.floor(DAILY_BUDGETS.playbookDraft.limit * 0.25);
    for (let i = 0; i < cap; i++) {
      expect(await spendDailyBudget('outage-rep', 'playbookDraft')).toBeNull();
    }
    const over = await spendDailyBudget('outage-rep', 'playbookDraft');
    expect(over?.status).toBe(429);
    // Another rep has their own allowance.
    expect(await spendDailyBudget('other-rep', 'playbookDraft')).toBeNull();
    expect(mocks.alert).toHaveBeenCalledWith('budget_limiter_unavailable', expect.anything());
  });

  it('stays fail-closed (503) for prospect chat answers and enrichment', async () => {
    mocks.check.mockResolvedValue(closed);
    expect((await spendDailyBudget('owner', 'chatAnswers'))?.status).toBe(503);
    expect((await spendDailyBudget('owner', 'enrichment'))?.status).toBe(503);
  });
});

it('honours the configured limit for the outage fallback, including zero', async () => {
  mocks.check.mockResolvedValue({ allowed: false, degraded: true, remaining: 0, retryAfter: 30 });
  expect(await spendDailyBudget('limited-outage', 'followupRefine', { limit: 4 })).toBeNull();
  expect((await spendDailyBudget('limited-outage', 'followupRefine', { limit: 4 }))?.status).toBe(
    429,
  );
  expect((await spendDailyBudget('zero-outage', 'followupRefine', { limit: 0 }))?.status).toBe(429);
});
