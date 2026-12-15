import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ calls: [] as [string, string][], deny: '' }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/db/landing', () => ({ pageGate: async () => ({ kind: 'missing' }) }));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '1.1.1.1',
  checkRateLimit: async (name: string, key: string) => {
    state.calls.push([name, key]);
    return name === state.deny ? { allowed: false, retryAfter: 7 } : { allowed: true };
  },
}));
import { GET } from '@/app/api/landing/[code]/status/route';

const get = (code: string) =>
  GET(new Request('https://x.test'), { params: Promise.resolve({ code }) });

beforeEach(() => {
  state.calls = [];
  state.deny = '';
});

it('limits per IP and card, with an IP-wide outer cap', async () => {
  await get('ABCDEFGH');
  expect(state.calls).toContainEqual(['landingStatusIp', '1.1.1.1']);
  expect(state.calls).toContainEqual(['landingStatus', 'ip:1.1.1.1:card:ABCDEFGH']);
});

it('one card exhausting its bucket does not touch the IP-wide one', async () => {
  state.deny = 'landingStatus';
  expect((await get('ABCDEFGH')).status).toBe(429);
  state.deny = 'landingStatusIp';
  expect((await get('ABCDEFGH')).status).toBe(429);
});

it('a malformed code mints no per-card key', async () => {
  const res = await get('nope');
  expect(res.status).toBe(404);
  expect(state.calls.map(([name]) => name)).not.toContain('landingStatus');
});

import { pollDelay } from '@/lib/browser/poll-delay';

it('polls 3s, then 5s, then 8s as the wait drags on', () => {
  const steps = [
    [0, 3000],
    [15_000, 5000],
    [45_000, 8000],
  ] as const;
  expect([0, 14_999, 15_000, 44_999, 45_000, 90_000].map((t) => pollDelay(t, steps))).toEqual([
    3000, 3000, 5000, 5000, 8000, 8000,
  ]);
});

it('past the IP-wide cap, no per-card key is touched', async () => {
  state.deny = 'landingStatusIp';
  expect((await get('ABCDEFGH')).status).toBe(429);
  expect(state.calls.map(([name]) => name)).toEqual(['landingStatusIp']);
});
