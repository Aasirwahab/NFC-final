import { expect, it, vi } from 'vitest';
import { POST } from '@/app/api/autopilot/sends/route';

const repAction = vi.hoisted(() => vi.fn());
vi.mock('@/lib/autopilot/service', () => ({ repAction }));
vi.mock('@/lib/env', () => ({ env: { AUTOPILOT_ENABLED: true } }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: vi.fn() }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: () => true }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: vi.fn(),
}));

it('counts all skipped messages separately from failures and global stops', async () => {
  const outcomes = ['gone', 'sending', 'sent', 'changed', 'invalid', 'stopped', 'ok'];
  for (const outcome of outcomes) repAction.mockResolvedValueOnce(outcome);
  repAction.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce('paused');
  const rows = Array.from({ length: outcomes.length + 3 }, () => ({
    sessionId: crypto.randomUUID(),
    version: 1,
  }));
  const response = await POST(
    new Request('http://localhost/api/autopilot/sends', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'send_all_now', rows }),
    }),
  );
  expect(await response.json()).toEqual({ skipped: 6, failed: 1, stopped: 'paused' });
  expect(repAction).toHaveBeenCalledTimes(rows.length - 1);
});
