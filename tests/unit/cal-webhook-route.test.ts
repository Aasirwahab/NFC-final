import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('@/lib/env', () => ({ env: { CAL_WEBHOOK_SECRET: 'whsec_test' } }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 }),
  clientIp: () => '9.9.9.9',
}));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc }) }));

import { POST } from '@/app/api/webhooks/cal/route';

const sessionId = '11111111-1111-4111-8111-111111111111';
const sign = (body: string) => createHmac('sha256', 'whsec_test').update(body).digest('hex');
const post = (body: string, signature = sign(body), extra: Record<string, string> = {}) =>
  POST(
    new Request('http://t/api/webhooks/cal', {
      method: 'POST',
      headers: { 'x-cal-signature-256': signature, ...extra },
      body,
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('POST /api/webhooks/cal, end to end with a real signature', () => {
  const body = JSON.stringify({
    triggerEvent: 'BOOKING_CREATED',
    payload: {
      uid: 'bk_1',
      startTime: '2026-12-20T10:00:00Z',
      attendees: [{ email: 'p@x.test', name: 'P' }],
      metadata: { session_id: sessionId },
    },
  });

  it('records a correctly signed booking', async () => {
    m.rpc.mockResolvedValue({ data: 'created', error: null });
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'created' });
    expect(m.rpc).toHaveBeenCalledWith(
      'record_booking',
      expect.objectContaining({ p_uid: 'bk_1', p_status: 'confirmed', p_session_id: sessionId }),
    );
  });

  it('rejects a wrong signature without touching the database', async () => {
    expect((await post(body, 'a'.repeat(64))).status).toBe(401);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('refuses an oversize body before and after reading it', async () => {
    const big = 'x'.repeat(300 * 1024);
    expect((await post(big, sign(big), { 'content-length': String(big.length) })).status).toBe(413);
    expect((await post(big)).status).toBe(413);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
