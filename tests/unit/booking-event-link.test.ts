import { createHmac } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { POST } from '@/app/api/webhooks/cal/route';
const m = vi.hoisted(() => ({ one: vi.fn(), eq: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: { CAL_WEBHOOK_SECRET: 'test' } }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true }),
  clientIp: () => '',
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    rpc: async () => ({ data: 'created', error: null }),
    from: () => ({
      select: () => ({ eq: m.eq, abortSignal: vi.fn().mockReturnThis(), maybeSingle: m.one }),
    }),
  }),
}));
const id = '11111111-1111-4111-8111-111111111111';
it.each([
  [null, id, true],
  [id, null, false],
  [id, undefined, null],
] as const)(
  'reports saved attribution when metadata is %s and the stored link is %s',
  async (input, stored, linked) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      m.eq.mockReturnThis();
      if (stored === undefined) m.one.mockRejectedValueOnce(new Error('offline'));
      else m.one.mockResolvedValueOnce({ data: { session_id: stored }, error: null });
      const body = JSON.stringify({
        triggerEvent: 'BOOKING_RESCHEDULED',
        payload: { uid: 'replacement', rescheduleUid: 'original', metadata: { session_id: input } },
      });
      const res = await POST(
        new Request('http://test/api/webhooks/cal', {
          method: 'POST',
          body,
          headers: {
            'x-cal-signature-256': createHmac('sha256', 'test').update(body).digest('hex'),
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(m.eq).toHaveBeenCalledWith('provider_event_id', 'replacement');
      expect(JSON.parse(log.mock.calls.at(-1)?.[0])).toMatchObject({
        metadataPresent: Boolean(input),
        linked,
      });
      expect(log.mock.calls.at(-1)?.[0]).not.toContain(id);
    } finally {
      log.mockRestore();
    }
  },
);
