import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/http/client', () => ({ apiGet: get }));
import { pollRequests } from '@/lib/browser/request-poll';

const doc = { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', doc);
  doc.visibilityState = 'visible';
  get.mockReset().mockResolvedValue({ n: 1 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('the rep inbox does not read on mount, waits 30s, then backs off while nothing changes', async () => {
  const stop = pollRequests('/p', vi.fn(), {
    intervalMs: 30_000,
    immediate: false,
    backoff: 2,
    maxMs: 120_000,
  });
  expect(get).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(get).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledTimes(1); // first read: nothing to compare yet, stays 30s
  await vi.advanceTimersByTimeAsync(30_000);
  expect(get).toHaveBeenCalledTimes(2); // unchanged: next wait doubles to 60s
  await vi.advanceTimersByTimeAsync(59_999);
  expect(get).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledTimes(3);
  stop();
});

it('a hidden tab makes no reads, and a change resets the wait', async () => {
  const seen = vi.fn();
  const stop = pollRequests('/p', seen, { intervalMs: 1000, immediate: false, backoff: 2 });
  doc.visibilityState = 'hidden';
  await vi.advanceTimersByTimeAsync(10_000);
  expect(get).not.toHaveBeenCalled();
  doc.visibilityState = 'visible';
  await vi.advanceTimersByTimeAsync(1000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(seen).toHaveBeenCalledWith({ n: 1 });
  stop();
});

it('the prospect default still reads straight away', async () => {
  const stop = pollRequests('/p', vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(get).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(8000);
  expect(get).toHaveBeenCalledTimes(2);
  stop();
});
