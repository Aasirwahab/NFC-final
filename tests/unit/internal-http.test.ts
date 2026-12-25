import { afterEach, expect, it, vi } from 'vitest';
import { postToSelf } from '@/lib/http/internal';

const config = vi.hoisted(() => ({
  NEXT_PUBLIC_APP_URL: 'https://app.example.test',
  VERCEL_ENV: 'preview',
  VERCEL_URL: 'app-123.vercel.app',
  VERCEL_AUTOMATION_BYPASS_SECRET: 'automation-test',
}));
vi.mock('@/lib/env', () => ({ env: config }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('authenticates the worker on the exact protected preview without following redirects', async () => {
  const send = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', send);
  expect(await postToSelf('/api/jobs/run', 'worker')).toBe(true);
  expect(send).toHaveBeenCalledWith(
    new URL('https://app-123.vercel.app/api/jobs/run'),
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer worker', 'x-vercel-protection-bypass': 'automation-test' },
    }),
  );
});

it.each([
  ['production', 'app-123.vercel.app'],
  ['preview', 'app-123.vercel.app.example.test'],
  ['preview', ''],
])('omits preview credentials for %s with host %s', async (mode, host) => {
  const original = { ...config };
  const send = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal('fetch', send);
  try {
    Object.assign(config, { VERCEL_ENV: mode, VERCEL_URL: host });
    expect(await postToSelf('/api/jobs/run', 'worker')).toBe(false);
    expect(send).toHaveBeenCalledWith(
      new URL('https://app.example.test/api/jobs/run'),
      expect.objectContaining({ headers: { authorization: 'Bearer worker' } }),
    );
  } finally {
    Object.assign(config, original);
  }
});

it('rejects paths that change origin before sending credentials', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  await expect(postToSelf('/\\other.example.test', 'worker')).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
