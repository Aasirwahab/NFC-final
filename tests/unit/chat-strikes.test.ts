import { beforeEach, describe, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => {
  const exec = vi.fn();
  const chain = { incr: vi.fn(), expire: vi.fn(), exec };
  return {
    get: vi.fn(),
    multi: vi.fn(),
    chain,
  };
});
vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({
  env: { UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'x' },
}));
vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = redis.get;
    multi = redis.multi;
  },
}));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow() {}
  },
}));

import { addStrike, readStrikes } from '@/lib/security/rate-limit';

beforeEach(() => {
  vi.resetAllMocks();
  redis.chain.incr.mockReturnValue(redis.chain);
  redis.chain.expire.mockReturnValue(redis.chain);
  redis.multi.mockReturnValue(redis.chain);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('chat strike counters', () => {
  it('increments and sets the expiry (NX) in one atomic transaction', async () => {
    redis.chain.exec.mockResolvedValueOnce([1, 1]).mockResolvedValueOnce([2, 0]);
    expect(await addStrike('session:a', 60)).toBe(1);
    expect(await addStrike('session:a', 60)).toBe(2);
    expect(redis.chain.expire).toHaveBeenCalledWith('taplead:chat:strike:session:a', 60, 'NX');
    redis.get.mockResolvedValue(2);
    expect(await readStrikes('session:a')).toBe(2);
  });

  it('reads as locked when Redis is configured but down; adds 0', async () => {
    redis.get.mockRejectedValue(new Error('down'));
    redis.chain.exec.mockRejectedValue(new Error('down'));
    expect(await readStrikes('session:a')).toBe(Number.POSITIVE_INFINITY);
    expect(await addStrike('session:a', 60)).toBe(0);
  });
});
