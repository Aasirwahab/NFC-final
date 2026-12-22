import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ daily: vi.fn(), readCard: vi.fn() }));
// Approval (T-027) is tested in rep-approval.test.ts; here every rep is approved.
vi.mock('@/lib/env', () => ({ env: { TIMINGS_ENABLED: false } }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/ai/models', () => ({ visionModel: () => ({ model: {} }) }));
vi.mock('@/lib/capture/card', () => ({
  readCard: mocks.readCard,
  CardReaderUnavailableError: class extends Error {},
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true }),
  checkDailyBudget: mocks.daily,
}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { POST } from '@/app/api/capture/card/route';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function call(bytes: Uint8Array) {
  return POST(
    new Request('http://localhost/api/capture/card', {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.daily.mockResolvedValue({ allowed: true, degraded: false, remaining: 59, retryAfter: 0 });
  mocks.readCard.mockResolvedValue({ name: 'Ada' });
});

describe('POST /api/capture/card budget', () => {
  it('does not spend the budget on an empty or non-JPEG upload', async () => {
    expect((await call(new Uint8Array())).status).toBe(400);
    expect((await call(new Uint8Array([1, 2, 3, 4]))).status).toBe(400);
    expect(mocks.daily).not.toHaveBeenCalled();
  });

  it('spends one card scan on a real JPEG', async () => {
    const response = await call(JPEG);
    expect(response.status).toBe(200);
    expect(mocks.daily).toHaveBeenCalledWith('cardScan', 'u1', 60);
  });
});
