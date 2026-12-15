import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Redis is what stops a script from running up the model and search bill. When it is
 * configured but unreachable, spend is refused rather than waved through (P0), while the
 * public landing limits keep working from per-instance memory.
 */

const state = vi.hoisted(() => ({
  limit: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  alert: vi.fn(),
  env: {
    UPSTASH_REDIS_REST_URL: 'https://redis.test' as string | undefined,
    UPSTASH_REDIS_REST_TOKEN: 'x' as string | undefined,
    VERCEL_ENV: 'production' as string | undefined,
  },
}));

vi.mock('@/lib/env', () => ({ env: state.env }));
vi.mock('@/lib/alert', () => ({ alert: state.alert }));
vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = state.get;
    set = state.set;
  },
}));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow() {}
    static fixedWindow() {}
    limit = state.limit;
  },
}));

import { checkDailyBudget, checkRateLimit, readStrikes } from '@/lib/security/rate-limit';
import { claimOnce } from '@/lib/security/once';

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  state.limit.mockRejectedValue(new Error('redis down'));
});

describe('rate limits with Redis down', () => {
  it('refuses chat (paid model calls) and raises redis_degraded', async () => {
    const result = await checkRateLimit('chat', 'ip-chat');
    expect(result).toMatchObject({ allowed: false, degraded: true });
    expect(state.alert).toHaveBeenCalledWith(
      'redis_degraded',
      expect.objectContaining({ limit: 'chat', failedClosed: true }),
    );
  });

  it('keeps public pages up, but counts per instance in memory', async () => {
    // landingEmail allows 3 an hour: the fourth from one IP is refused even with Redis down.
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await checkRateLimit('landingEmail', 'ip-mem'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.every((r) => r.degraded)).toBe(true);
    expect(results[3]!.retryAfter).toBeGreaterThan(0);
    // Another visitor is unaffected.
    expect((await checkRateLimit('landingEmail', 'ip-other')).allowed).toBe(true);
    expect(state.alert).toHaveBeenCalledWith(
      'redis_degraded',
      expect.objectContaining({ limit: 'landingEmail', failedClosed: false }),
    );
  });

  it('alerts at most once a minute per limit', async () => {
    await checkRateLimit('landing', 'a');
    await checkRateLimit('landing', 'b');
    expect(state.alert).toHaveBeenCalledTimes(1);
  });

  it('still caps profile writes at 30 per rep during a Redis outage', async () => {
    for (let i = 0; i < 30; i += 1) {
      expect((await checkRateLimit('profile', 'rep-1')).allowed).toBe(true);
    }
    expect(await checkRateLimit('profile', 'rep-1')).toMatchObject({
      allowed: false,
      degraded: true,
    });
    expect((await checkRateLimit('profile', 'rep-2')).allowed).toBe(true);
  });

  it('refuses daily spend budgets (AI and search) instead of failing open', async () => {
    const result = await checkDailyBudget('lookups', 'user-1', 200);
    expect(result).toMatchObject({ allowed: false, degraded: true });
    expect(state.alert).toHaveBeenCalledWith(
      'redis_degraded',
      expect.objectContaining({ limit: 'lookups', failedClosed: true }),
    );
  });

  it('reads chat strikes as locked, not as a clean slate', async () => {
    state.get.mockRejectedValue(new Error('redis down'));
    expect(await readStrikes('session:a')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('claimOnce', () => {
  it('stays open by default, so a view is never lost', async () => {
    state.set.mockRejectedValue(new Error('redis down'));
    expect(await claimOnce('view:1', 60)).toBe(true);
  });

  it('fails closed on request: the daily purge must not run every minute', async () => {
    state.set.mockRejectedValue(new Error('redis down'));
    expect(await claimOnce('retention-purge:x', 60, { failClosed: true })).toBe(false);
  });

  it('still lets the first caller win and refuses the second', async () => {
    state.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    expect(await claimOnce('k', 60, { failClosed: true })).toBe(true);
    expect(await claimOnce('k', 60, { failClosed: true })).toBe(false);
  });
});

describe('with no Redis configured (local, CI)', () => {
  it('does not enforce anything and does not alert', async () => {
    vi.resetModules();
    state.env.UPSTASH_REDIS_REST_URL = undefined;
    state.env.UPSTASH_REDIS_REST_TOKEN = undefined;
    state.env.VERCEL_ENV = undefined;
    const rl = await import('@/lib/security/rate-limit');
    const once = await import('@/lib/security/once');
    expect(await rl.checkRateLimit('chat', 'ip')).toMatchObject({ allowed: true, degraded: true });
    expect(await rl.checkDailyBudget('lookups', 'u', 5)).toMatchObject({ allowed: true });
    expect(await once.claimOnce('k', 60, { failClosed: true })).toBe(true);
    expect(state.alert).not.toHaveBeenCalled();
  });
});

describe('a limiter that RESOLVES with reason timeout is an outage too', () => {
  const timeout = { success: true, remaining: 99, reset: Date.now() + 1000, reason: 'timeout' };

  it('refuses chat', async () => {
    state.limit.mockReset().mockResolvedValue(timeout);
    expect(await checkRateLimit('chat', 'ip-t1')).toMatchObject({ allowed: false, degraded: true });
  });

  it('refuses a daily budget', async () => {
    state.limit.mockReset().mockResolvedValue(timeout);
    expect(await checkDailyBudget('b-timeout', 'u1', 5)).toMatchObject({
      allowed: false,
      degraded: true,
    });
  });

  it('counts a public limit in memory', async () => {
    state.limit.mockReset().mockResolvedValue(timeout);
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await checkRateLimit('landingEmail', 'ip-t2'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
  });
});

describe('claimOnce with a Redis that never answers', () => {
  it('gives up after about 1.5s: fail-open by default, fail-closed when asked', async () => {
    vi.useFakeTimers();
    try {
      state.set.mockReturnValue(new Promise(() => {}));
      const open = claimOnce('hang-open', 60);
      const closed = claimOnce('hang-closed', 60, { failClosed: true });
      await vi.advanceTimersByTimeAsync(1_600);
      expect(await open).toBe(true);
      expect(await closed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
