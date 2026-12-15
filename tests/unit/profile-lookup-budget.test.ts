import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-068: the REAL spendDailyBudget and checkDailyBudget, over an in-memory stand-in for the
 * Upstash fixed-window limiter (the same module-mock pattern as fail-closed.test.ts), prove
 * a rep gets exactly 30 profile lookups a day, per rep, and fails closed when Redis is down.
 */
const state = vi.hoisted(() => ({
  used: new Map<string, number>(),
  down: false,
  env: {
    UPSTASH_REDIS_REST_URL: 'https://redis.test',
    UPSTASH_REDIS_REST_TOKEN: 'x',
    VERCEL_ENV: 'production',
  },
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: state.env }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));
vi.mock('@upstash/redis', () => ({ Redis: class {} }));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    constructor(private config: { limiter: number; prefix: string }) {}
    static fixedWindow(tokens: number) {
      return tokens;
    }
    async limit(key: string) {
      if (state.down) throw new Error('redis down');
      const id = `${this.config.prefix}:${key}`;
      const n = (state.used.get(id) ?? 0) + 1;
      state.used.set(id, n);
      return {
        success: n <= this.config.limiter,
        remaining: Math.max(0, this.config.limiter - n),
        reset: Date.now() + 3_600_000,
      };
    }
  },
}));

import { DAILY_BUDGETS, spendDailyBudget } from '@/lib/security/budget';

beforeEach(() => {
  state.used.clear();
  state.down = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('profileLookup daily budget (real spendDailyBudget)', () => {
  it('allows 30 lookups, refuses the 31st with a 429, and counts per rep', async () => {
    expect(DAILY_BUDGETS.profileLookup.limit).toBe(30);
    for (let i = 0; i < 30; i++) {
      expect(await spendDailyBudget('rep-a', 'profileLookup')).toBeNull();
    }
    const refused = await spendDailyBudget('rep-a', 'profileLookup');
    expect(refused?.status).toBe(429);
    expect(await refused!.json()).toMatchObject({ error: 'daily_limit', budget: 'profileLookup' });
    // Another rep, and another budget for the same rep, are unaffected.
    expect(await spendDailyBudget('rep-b', 'profileLookup')).toBeNull();
    expect(await spendDailyBudget('rep-a', 'lookups')).toBeNull();
  });

  it('fails closed when the shared store is down', async () => {
    state.down = true;
    const refused = await spendDailyBudget('rep-a', 'profileLookup');
    expect(refused?.status).toBe(503);
  });
});
