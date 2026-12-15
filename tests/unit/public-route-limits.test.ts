import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ limit: vi.fn(), verify: vi.fn(), from: vi.fn(), rpc: vi.fn() }));

vi.mock('@/lib/env', () => ({
  env: { CAL_WEBHOOK_SECRET: 'secret', NEXT_PUBLIC_APP_URL: 'https://app.test' },
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: m.limit,
  clientIp: () => '9.9.9.9',
}));
vi.mock('@/lib/booking/signature', () => ({ verifyCalSignature: m.verify }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ from: m.from, rpc: m.rpc }) }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'rep-1', confirmedEmail: 'a@b.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));

import { POST as calWebhook } from '@/app/api/webhooks/cal/route';
import { POST as screenIssue } from '@/app/api/cards/screen/route';

const over = { allowed: false, degraded: false, remaining: 0, retryAfter: 42 };
const post = (url: string, body = '{}') =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('POST /api/webhooks/cal', () => {
  it('is rate limited per IP before the HMAC is even computed', async () => {
    m.limit.mockResolvedValue(over);
    const response = await calWebhook(post('http://t/api/webhooks/cal'));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(m.limit).toHaveBeenCalledWith('calWebhook', '9.9.9.9');
    expect(m.verify).not.toHaveBeenCalled();
  });

  it('still verifies the signature once under the limit', async () => {
    m.limit.mockResolvedValue({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 });
    m.verify.mockReturnValue(false);
    expect((await calWebhook(post('http://t/api/webhooks/cal'))).status).toBe(401);
  });
});

describe('POST /api/cards/screen', () => {
  it('has an outer per-rep limit that answers 429 before any database work', async () => {
    m.limit.mockResolvedValue(over);
    const response = await screenIssue(post('http://t/api/cards/screen'));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(m.limit).toHaveBeenCalledWith('screenIssue', 'rep-1');
    expect(m.from).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
