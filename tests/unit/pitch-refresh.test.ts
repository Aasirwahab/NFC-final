import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  PITCH_REFRESH_EVERY_MS,
  PITCH_REFRESH_FOR_MS,
  startPitchRefresh,
} from '@/app/(app)/sessions/[id]/edit/pitch-refresh';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each(['queued', 'processing'])('re-reads the lead while the pitch is %s', (status) => {
  const refresh = vi.fn();
  const stop = startPitchRefresh(status, refresh);
  vi.advanceTimersByTime(PITCH_REFRESH_EVERY_MS * 3);
  expect(refresh).toHaveBeenCalledTimes(3);
  stop();
  vi.advanceTimersByTime(PITCH_REFRESH_EVERY_MS * 3);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it.each(['completed', 'failed', 'pending'])('does not poll once the status is %s', (status) => {
  const refresh = vi.fn();
  startPitchRefresh(status, refresh);
  vi.advanceTimersByTime(PITCH_REFRESH_EVERY_MS * 5);
  expect(refresh).not.toHaveBeenCalled();
});

it('gives up after the cap so a lost job cannot poll for ever', () => {
  const refresh = vi.fn();
  startPitchRefresh('processing', refresh);
  vi.advanceTimersByTime(PITCH_REFRESH_FOR_MS + PITCH_REFRESH_EVERY_MS * 5);
  const calls = refresh.mock.calls.length;
  vi.advanceTimersByTime(PITCH_REFRESH_EVERY_MS * 10);
  expect(refresh.mock.calls.length).toBe(calls);
  expect(calls).toBeLessThanOrEqual(PITCH_REFRESH_FOR_MS / PITCH_REFRESH_EVERY_MS + 1);
});
