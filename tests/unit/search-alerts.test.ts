import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/lib/alert', () => ({ alert: m.alert }));
vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: vi.fn() }));

import { callFixedApi } from '@/lib/http/fixed-api';
import {
  resetSearchAlerts,
  serpApiSearch,
  serperSearch,
  withFallback,
} from '@/lib/search/providers';
import type { SearchFn } from '@/lib/search/types';

const mocked = vi.mocked(callFixedApi);
const found: SearchFn = async () => [{ url: 'https://a.example', title: 't', snippet: 's' }];
const reject = (status: number) =>
  mocked.mockRejectedValue(
    Object.assign(new Error('HTTP ' + status), { reason: 'status', status }),
  );

beforeEach(() => {
  resetSearchAlerts();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mocked.mockReset();
  m.alert.mockReset();
});

describe('search failure alerts', () => {
  it('alerts once on a 429, not again within the hour, again after it', async () => {
    reject(429);
    const search = withFallback(serpApiSearch('k'), found)!;
    await search('q');
    await search('q');
    expect(m.alert).toHaveBeenCalledTimes(1);
    expect(m.alert).toHaveBeenCalledWith('search_unavailable', {
      provider: 'serpapi',
      status: 429,
      reason: 'http_429',
    });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3_600_001);
    await search('q');
    expect(m.alert).toHaveBeenCalledTimes(2);
  });

  it('alerts only for the provider that failed when the fallback answers', async () => {
    reject(401);
    await withFallback(serperSearch('k'), found)!('q');
    expect(m.alert).toHaveBeenCalledTimes(1);
    expect(m.alert.mock.calls[0]![1]).toMatchObject({ provider: 'serper', reason: 'http_401' });
  });

  it('alerts search_all_down once when nothing answered', async () => {
    reject(402);
    const search = withFallback(serperSearch('k'), serpApiSearch('k'))!;
    await expect(search('q')).rejects.toThrow();
    await expect(search('q')).rejects.toThrow();
    const events = m.alert.mock.calls.map((c) => c[0]);
    expect(events.filter((e) => e === 'search_all_down')).toHaveLength(1);
    expect(events.filter((e) => e === 'search_unavailable')).toHaveLength(2);
    expect(m.alert).toHaveBeenCalledWith('search_all_down', { providers: ['serper', 'serpapi'] });
  });

  it('alerts a timeout only after 3 in a row, and a success resets the count', async () => {
    const timeout = () =>
      mocked.mockRejectedValue(Object.assign(new Error('slow'), { reason: 'timeout' }));
    const search = withFallback(serperSearch('k'), found)!;
    timeout();
    await search('q');
    await search('q');
    expect(m.alert).not.toHaveBeenCalled();
    mocked.mockResolvedValue({ organic: [] });
    await serperSearch('k')('q');
    timeout();
    await search('q');
    await search('q');
    expect(m.alert).not.toHaveBeenCalled();
    await search('q');
    expect(m.alert).toHaveBeenCalledWith(
      'search_unavailable',
      expect.objectContaining({ reason: 'timeout' }),
    );
  });

  it('never puts the key or the query in the payload', async () => {
    reject(429);
    const search = withFallback(serperSearch('secret-key-123'), serpApiSearch('secret-key-456'))!;
    await expect(search('Sam Patel Brightpath')).rejects.toThrow();
    const sent = JSON.stringify(m.alert.mock.calls);
    expect(sent).not.toContain('secret-key');
    expect(sent).not.toContain('Brightpath');
  });
});

it('alerts a rejected key before waiting for the fallback', async () => {
  reject(403);
  let finish!: (results: Awaited<ReturnType<SearchFn>>) => void;
  const waiting = new Promise<Awaited<ReturnType<SearchFn>>>((resolve) => {
    finish = resolve;
  });
  const search = withFallback(serperSearch('fictional-key'), () => waiting)!;
  const result = search('fiction');
  await vi.waitFor(() =>
    expect(m.alert).toHaveBeenCalledWith(
      'search_unavailable',
      expect.objectContaining({ provider: 'serper', reason: 'http_403' }),
    ),
  );
  finish([]);
  await expect(result).resolves.toMatchObject({ partial: true });
});

it('alerts when a direct probe reaches the outage threshold', async () => {
  reject(500);
  const search = serperSearch('fictional-key');
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(search('fiction', { probe: true })).rejects.toThrow();
  }
  expect(m.alert).toHaveBeenCalledExactlyOnceWith(
    'search_unavailable',
    expect.objectContaining({ reason: 'http_500' }),
  );
});
