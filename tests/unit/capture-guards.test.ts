import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/http/client';
import * as guards from '@/lib/capture/phone-owner';
it('reloads restored documents even when neither account had a binding', () => {
  const reload = vi.fn();
  const target = new EventTarget();
  const off = guards.watchAccount(target, 'bob', reload);
  target.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  expect(reload).toHaveBeenCalledOnce();
  off();
});
it.each([401, 403])('locks cold Capture on %i', (status) => {
  expect(guards.accountDenied(new ApiError(status, 'denied'))).toBe(true);
  expect(guards.accountDenied(new TypeError())).toBe(false);
});
it('offers retry on a hung sign out', async () => {
  vi.useFakeTimers();
  try {
    const retry = vi.fn();
    const result = guards.signOutWithDeadline(() => new Promise(() => {})).catch(retry);
    await vi.advanceTimersByTimeAsync(8001);
    await result;
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
