import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  redis: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  eval: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  probe: vi.fn(),
  targets: vi.fn(),
  state: vi.fn(),
}));
vi.mock('@/lib/security/once', () => ({
  withRedis: m.redis,
  acquireLease: m.acquire,
  releaseLease: m.release,
}));
vi.mock('@/lib/search/state', () => ({
  REAL_SEARCH_KEY: 'last-real',
  readProviderState: m.state,
  readProviderStates: async (ids: string[]) => Promise.all(ids.map((id) => m.state(id))),
}));
vi.mock('@/lib/search/server', () => ({ searchProbeTargets: m.targets, probeSearch: m.probe }));

import { eventLiveUntil, runEventSearch, setEventLive } from '@/lib/search/event';

beforeEach(() => {
  vi.resetAllMocks();
  m.redis.mockImplementation(async (fn) =>
    fn({ get: m.get, mget: m.get, set: m.set, eval: m.eval }),
  );
  m.targets.mockReturnValue([{ provider: 'serper', search: vi.fn() }]);
  m.acquire.mockResolvedValue('lease');
  m.set.mockResolvedValue('OK');
});

it('limits Event live to twelve hours, and reads its shared end time', async () => {
  await expect(setEventLive(721)).resolves.toBe(false);
  expect(m.set).not.toHaveBeenCalled();
  await expect(setEventLive(720)).resolves.toBe(true);
  expect(m.set).toHaveBeenCalledWith(expect.any(String), expect.any(Number), { ex: 43_200 });
  m.get.mockResolvedValue(Date.now() + 60_000);
  expect(await eventLiveUntil()).toBeGreaterThan(Date.now());
});

it('only probes when live and idle, holds a shared lease, and rechecks after taking it', async () => {
  const now = Date.now();
  m.get.mockResolvedValueOnce([null, null, null]);
  await runEventSearch();
  m.get.mockResolvedValueOnce([now + 60_000, now - 60_000, null]);
  await runEventSearch();
  expect(m.acquire).not.toHaveBeenCalled();
  m.get.mockResolvedValueOnce([now + 60_000, null, null]);
  m.eval.mockResolvedValueOnce(0);
  await runEventSearch();
  expect(m.eval).toHaveBeenCalledOnce();
  expect(m.probe).not.toHaveBeenCalled();
  expect(m.release).toHaveBeenCalledTimes(1);
});

it('claims a cooldown before a probe and releases the lease even when the probe throws', async () => {
  m.get.mockResolvedValue([Date.now() + 60_000, null, null]);
  m.eval.mockResolvedValue(1);
  m.probe.mockRejectedValue(new Error('fictional failure'));
  await expect(runEventSearch()).resolves.toBeUndefined();
  expect(m.eval).toHaveBeenCalledWith(expect.stringContaining('NX'), expect.any(Array), [
    expect.any(Number),
    1800,
  ]);
  expect(m.probe).toHaveBeenCalledTimes(1);
  expect(m.release).toHaveBeenCalledTimes(1);
});

it('probes an older backup even when the primary is available', async () => {
  m.targets.mockReturnValue([{ provider: 'serper' }, { provider: 'serpapi' }]);
  m.state.mockImplementation(async (id) =>
    id === 'serper' ? { lastSuccess: 200 } : { lastFailure: 100 },
  );
  m.get.mockResolvedValue([Date.now() + 60_000, null, null]);
  m.eval.mockResolvedValue(1);
  await runEventSearch();
  expect(m.probe).toHaveBeenCalledWith({ provider: 'serpapi' });
});
