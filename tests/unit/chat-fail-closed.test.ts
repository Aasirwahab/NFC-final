import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ generateText: vi.fn(), pageGate: vi.fn(), limit: vi.fn() }));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: m.generateText,
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock('@/lib/ai/models', () => ({ modelFor: () => ({ model: 'test' }) }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => null }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/db/landing', () => ({ pageGate: m.pageGate }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => false }));
vi.mock('@/lib/env', () => ({ env: { CHAT_ENABLED: true } }));
vi.mock('@/lib/alert', () => ({ alert: () => {} }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: async () => null }));
vi.mock('@/lib/security/rate-limit', () => ({
  readStrikes: async () => 0,
  addStrike: async () => 0,
  clientIp: () => '127.0.0.1',
  checkRateLimit: m.limit,
}));

import { POST } from '@/app/api/chat/route';

const post = () =>
  POST(
    new Request('http://t/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'ABCD2345', message: 'What does it cost?' }),
    }),
  );

beforeEach(() => vi.resetAllMocks());

describe('POST /api/chat when the rate limiter is down', () => {
  it('answers a friendly 503 and makes no model call', async () => {
    m.limit.mockResolvedValue({ allowed: false, degraded: true, remaining: 0, retryAfter: 30 });
    const response = await post();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'chat_unavailable' });
    expect(m.pageGate).not.toHaveBeenCalled();
    expect(m.generateText).not.toHaveBeenCalled();
  });

  it('still answers 429 for an ordinary over-limit visitor', async () => {
    m.limit.mockResolvedValue({ allowed: false, degraded: false, remaining: 0, retryAfter: 30 });
    expect((await post()).status).toBe(429);
  });
});
