import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_CARD, NO_PROFILE } from '@/lib/capture/card-fields';

const mocks = vi.hoisted(() => ({
  daily: vi.fn(),
  generateText: vi.fn(),
  fallback: false,
  env: { TIMINGS_ENABLED: false },
}));
vi.mock('@/lib/env', () => ({ env: mocks.env }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'u1', email: 'a@example.test' }),
}));
vi.mock('@/lib/ai/models', () => ({
  visionModel: (which?: string) => {
    if (which === 'fallback' && !mocks.fallback) return null;
    const id = which === 'fallback' ? 'test/fallback' : 'test/primary';
    return { id, model: id };
  },
}));
vi.mock('ai', () => ({
  generateText: mocks.generateText,
  Output: { object: (schema: unknown) => schema },
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true }),
  checkDailyBudget: mocks.daily,
}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { POST } from '@/app/api/capture/card/route';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function call(bytes: Uint8Array, source = '') {
  return POST(
    new Request('http://localhost/api/capture/card' + source, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg' },
      body: bytes as Uint8Array<ArrayBuffer>,
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.daily.mockResolvedValue({ allowed: true, degraded: false, remaining: 59, retryAfter: 0 });
  mocks.fallback = false;
  mocks.env.TIMINGS_ENABLED = false;
  mocks.generateText.mockResolvedValue({ output: { ...NO_CARD, name: 'Ada Example' } });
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
  it('keeps the 25-second signal and SDK default retries when fallback is unset', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      expect((await call(JPEG)).status).toBe(200);
      expect(timeout).toHaveBeenCalledWith(25_000);
      expect(mocks.generateText.mock.calls[0]?.[0]).not.toHaveProperty('maxRetries');
      expect(mocks.generateText).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('fast card scans', () => {
  const pending = () => new Promise<never>(() => {});
  const options = (index: number) => mocks.generateText.mock.calls[index]?.[0];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.fallback = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts the fallback after 2.5 s, aborts the loser, logs the winner and debits once', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.env.TIMINGS_ENABLED = true;
    mocks.generateText.mockImplementationOnce(pending);
    const response = call(JPEG);
    await vi.advanceTimersByTimeAsync(2499);
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
    expect(await (await response).json()).toMatchObject({ name: 'Ada Example' });
    expect(options(0).abortSignal.aborted).toBe(true);
    expect(options(1).abortSignal.aborted).toBe(false);
    expect(mocks.daily).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({ model: 'test/fallback' });
  });

  it('returns a quick primary answer without calling the fallback', async () => {
    expect((await call(JPEG)).status).toBe(200);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
  });

  it('starts the fallback immediately after a primary failure, including for a screenshot', async () => {
    mocks.generateText.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({
      output: { ...NO_PROFILE, linkedin: 'linkedin.com/in/fictional-example' },
    });
    const response = call(JPEG, '?source=profile');
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
    expect(options(0).maxRetries).toBe(0);
    expect(await (await response).json()).toMatchObject({
      linkedin: 'https://www.linkedin.com/in/fictional-example',
    });
  });

  it('lets a populated fallback beat an empty primary after field cleaning', async () => {
    mocks.generateText.mockResolvedValueOnce({ output: { ...NO_CARD, email: 'invalid' } });
    const response = call(JPEG);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await (await response).json()).toMatchObject({ name: 'Ada Example' });
  });

  it.each([
    ['empty', 'fail', 200],
    ['fail', 'empty', 200],
    ['empty', 'empty', 200],
    ['fail', 'fail', 502],
  ])('settles immediately for %s then %s', async (first, second, status) => {
    for (const outcome of [first, second]) {
      if (outcome === 'empty') mocks.generateText.mockResolvedValueOnce({ output: NO_CARD });
      else mocks.generateText.mockRejectedValueOnce(new Error('unavailable'));
    }
    const done = vi.fn();
    const response = call(JPEG).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
    expect(done.mock.calls[0]?.[0]?.status).toBe(status);
    expect(await done.mock.calls[0]?.[0].json()).toEqual(
      status === 200 ? NO_CARD : { error: 'scan_unavailable' },
    );
    await response;
  });

  it('accepts a slow primary after the hedge starts and aborts the fallback', async () => {
    const primary = Promise.withResolvers<{ output: typeof NO_CARD }>();
    mocks.generateText.mockReturnValueOnce(primary.promise).mockImplementationOnce(pending);
    const response = call(JPEG);
    await vi.advanceTimersByTimeAsync(2500);
    expect(mocks.generateText).toHaveBeenCalledTimes(2);
    primary.resolve({ output: { ...NO_CARD, name: 'Ada Example' } });
    expect(await (await response).json()).toMatchObject({ name: 'Ada Example' });
    expect(options(0).abortSignal.aborted).toBe(false);
    expect(options(1).abortSignal.aborted).toBe(true);
  });

  it('holds a single empty answer until the five-second deadline', async () => {
    mocks.generateText.mockResolvedValueOnce({ output: NO_CARD }).mockImplementationOnce(pending);
    const settled = vi.fn();
    const response = call(JPEG).then(settled);
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await (settled.mock.calls[0]?.[0] as Response).json()).toEqual(NO_CARD);
    expect(options(1).abortSignal.aborted).toBe(true);
    await response;
  });

  it('returns scan_unavailable at five seconds even if neither model settles on abort', async () => {
    mocks.generateText.mockImplementation(pending);
    const settled = vi.fn();
    const response = call(JPEG).then(settled);
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.mock.calls[0]?.[0].status).toBe(502);
    expect(await settled.mock.calls[0]?.[0].json()).toEqual({ error: 'scan_unavailable' });
    expect(options(0).abortSignal.aborted).toBe(true);
    expect(options(1).abortSignal.aborted).toBe(true);
    await response;
  });
});

it('issues a short-lived receipt after reading a card with a name and company website', async () => {
  Object.assign(mocks.env, {
    EMAIL_FINDER_ENABLED: true,
    ANYMAIL_FINDER_API_KEY: 'dummy',
    WORKER_SECRET: 'made-up-key-only-for-local-tests',
  });
  try {
    mocks.generateText.mockResolvedValue({
      output: { ...NO_CARD, name: 'Ada Example', website: 'example.test' },
    });
    expect(
      await (await call(JPEG, '?session_id=11111111-1111-4111-8111-111111111111')).json(),
    ).toHaveProperty('scan_receipt', expect.any(String));
    expect(
      await (
        await call(JPEG, '?source=profile&session_id=11111111-1111-4111-8111-111111111111')
      ).json(),
    ).not.toHaveProperty('scan_receipt');
  } finally {
    Object.assign(mocks.env, { EMAIL_FINDER_ENABLED: false });
  }
});
