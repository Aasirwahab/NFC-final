import { expect, it, vi } from 'vitest';

const run = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/once', () => ({ withRedis: run }));

import { readSearchHealth, recordProviderOutcome } from '@/lib/search/state';

it('reports stored health only, including stale and missing evidence', async () => {
  const now = Date.now();
  run.mockResolvedValueOnce([
    { lastSuccess: now },
    { lastFailure: now, reason: 'http_401' },
    { lastFailure: now - 86_400_001, reason: 'http_402' },
  ]);
  await expect(readSearchHealth(['serper', 'serpapi', 'exa'])).resolves.toEqual({
    status: 'degraded',
    reasons: ['serpapi: http_401', 'exa: no recent check'],
  });
  run.mockResolvedValueOnce([{ lastFailure: now, reason: 'http_429' }]);
  expect((await readSearchHealth(['serper'])).status).toBe('down');
  run.mockResolvedValueOnce(null);
  expect((await readSearchHealth(['serper'])).status).toBe('unknown');
});

it.each([
  [401, 600_000],
  [402, 600_000],
  [403, 600_000],
  [429, 60_000],
  [500, 0],
])('records HTTP %s with the required backoff', async (status, delay) => {
  const evalScript = vi.fn().mockResolvedValue(1);
  run.mockImplementationOnce((fn) => fn({ eval: evalScript }));
  const now = Date.now();
  await recordProviderOutcome('serper', now, { status, reason: `http_${status}` });
  expect(evalScript.mock.calls[0]?.[2]).toEqual([now, `http_${status}`, delay ? now + delay : 0]);
});

it('reports down with a failed provider and an unobserved one', async () => {
  run.mockResolvedValueOnce([{ lastFailure: Date.now(), reason: 'http_401' }, null]);
  await expect(readSearchHealth(['serper', 'serpapi'])).resolves.toEqual({
    status: 'down',
    reasons: ['serper: http_401', 'serpapi: no recent check'],
  });
});
