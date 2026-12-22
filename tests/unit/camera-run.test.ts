import { it, expect, vi } from 'vitest';
import { CameraRun, steadyReader } from '@/app/(app)/sessions/[id]/edit/camera-run';
it('shares one stream across steps and people, stops on hide and exit', async () => {
  const stop = vi.fn(),
    track = { stop, addEventListener: vi.fn() };
  const get = vi.fn(async () => ({ getTracks: () => [track] }) as unknown as MediaStream);
  const run = new CameraRun(get, vi.fn());
  for (const step of ['Who', 'Topics', 'Save', 'Next person', 'scan']) {
    await run.start();
    expect(get, step).toHaveBeenCalledTimes(1);
  }
  expect(get).toHaveBeenCalledTimes(1);
  run.stop();
  expect(stop).toHaveBeenCalledOnce();
  await run.start();
  run.stop();
  expect(stop).toHaveBeenCalledTimes(2);
});
it('drops a camera granted after leaving', async () => {
  const stop = vi.fn();
  const run = new CameraRun(
    async () =>
      ({ getTracks: () => [{ stop, addEventListener: vi.fn() }] }) as unknown as MediaStream,
    vi.fn(),
  );
  const pending = run.start();
  run.stop();
  await pending;
  expect(stop).toHaveBeenCalledOnce();
});
it('locks one automatic shot per person only after steady detail', () => {
  const read = steadyReader();
  const frame = new Uint8ClampedArray(64 * 64 * 4);
  expect(read(frame, 64)).toBe(false);
  for (let i = 0; i < frame.length; i++) frame[i] = i % 32 < 16 ? 0 : 255;
  expect(Array.from({ length: 15 }, () => read(frame, 64)).filter(Boolean)).toHaveLength(1);
});

it('restarts once after a mute, then waits for the rep', async () => {
  const events = [new EventTarget(), new EventTarget(), new EventTarget()];
  let i = 0;
  const get = vi.fn(async () => {
    const track = Object.assign(events[i++]!, { stop: vi.fn() });
    return { getTracks: () => [track] } as unknown as MediaStream;
  });
  const display = vi.fn();
  const run = new CameraRun(get, display);
  await run.start();
  vi.useFakeTimers();
  Object.assign(events[0]!, { muted: true });
  events[0]!.dispatchEvent(new Event('mute'));
  await vi.advanceTimersByTimeAsync(500);
  Object.assign(events[0]!, { muted: false });
  events[0]!.dispatchEvent(new Event('unmute'));
  await vi.advanceTimersByTimeAsync(2000);
  expect(get).toHaveBeenCalledOnce();
  Object.assign(events[0]!, { muted: true });
  events[0]!.dispatchEvent(new Event('mute'));
  await vi.advanceTimersByTimeAsync(2001);
  await Promise.resolve();
  expect(get).toHaveBeenCalledTimes(2);
  events[0]!.dispatchEvent(new Event('ended'));
  expect(get).toHaveBeenCalledTimes(2);
  events[1]!.dispatchEvent(new Event('ended'));
  expect(display).toHaveBeenLastCalledWith('paused');
  run.resume();
  await Promise.resolve();
  expect(get).toHaveBeenCalledTimes(3);
  vi.useRealTimers();
  run.stop();
});

it('earns a fresh restart after ten healthy seconds', async () => {
  vi.useFakeTimers();
  try {
    const get = vi.fn(async () => ({ getTracks: () => [] }) as unknown as MediaStream);
    const camera = new CameraRun(get, vi.fn());
    await camera.start();
    camera.restart();
    await vi.advanceTimersByTimeAsync(10001);
    camera.restart();
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
