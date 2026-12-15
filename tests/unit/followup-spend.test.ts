import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  env: { FOLLOWUP_REFINE_DAILY_PER_REP: 30, FOLLOWUP_REFINE_DAILY_ACCOUNT: 300 },
  rep: vi.fn(),
  account: vi.fn(),
  fallback: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/security/budget', () => ({
  spendDailyBudget: m.rep,
  spendOutageFallback: m.fallback,
  limitMessage: () => 'Daily limit reached for follow-up rewrites. It resets at midnight UTC.',
}));
vi.mock('@/lib/security/rate-limit', () => ({ checkDailyBudget: m.account }));

import { ACCOUNT_LIMIT_MESSAGE, spendRefine } from '@/lib/followup/spend';

beforeEach(() => {
  vi.clearAllMocks();
  m.env.FOLLOWUP_REFINE_DAILY_PER_REP = 30;
  m.env.FOLLOWUP_REFINE_DAILY_ACCOUNT = 300;
  m.rep.mockResolvedValue(null);
  m.fallback.mockReturnValue(true);
  m.account.mockResolvedValue({ allowed: true, degraded: false });
});

describe('refine spend caps', () => {
  it('lets a rewrite through under both caps, using the env limits', async () => {
    expect(await spendRefine('u')).toBeNull();
    expect(m.rep).toHaveBeenCalledWith('u', 'followupRefine', { limit: 30 });
    expect(m.account).toHaveBeenCalledWith('followupRefineAccount', 'all', 300);
  });

  it('stops a rep at their own cap without touching the account counter', async () => {
    const limited = Response.json({ message: 'rep cap' }, { status: 429 });
    m.rep.mockResolvedValue(limited);
    expect(await spendRefine('u')).toBe(limited);
    expect(m.account).not.toHaveBeenCalled();
  });

  it('stops every rep at the account-wide cap, with a message that says what to do', async () => {
    m.account.mockResolvedValue({ allowed: false, degraded: false });
    const response = (await spendRefine('u'))!;
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: 'daily_limit',
      message: ACCOUNT_LIMIT_MESSAGE,
    });
  });

  it('keeps going on the per-rep outage allowance when the shared store is down', async () => {
    m.account.mockResolvedValue({ allowed: false, degraded: true });
    expect(await spendRefine('u')).toBeNull();
    expect(m.fallback).toHaveBeenCalledWith('all', 'followupRefineAccount', 300);
    m.account.mockResolvedValue({ allowed: true, degraded: true });
    m.fallback.mockReturnValue(false);
    expect((await spendRefine('other'))?.status).toBe(429);
  });

  it('turns rewrites off with 0, for the rep or the account, without any counter call', async () => {
    m.env.FOLLOWUP_REFINE_DAILY_PER_REP = 0;
    expect((await spendRefine('u'))!.status).toBe(429);
    expect(m.rep).not.toHaveBeenCalled();
    m.env.FOLLOWUP_REFINE_DAILY_PER_REP = 30;
    m.env.FOLLOWUP_REFINE_DAILY_ACCOUNT = 0;
    expect((await spendRefine('u'))!.status).toBe(429);
    expect(m.account).not.toHaveBeenCalled();
    expect(m.rep).not.toHaveBeenCalled();
  });
});
