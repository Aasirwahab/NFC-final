import { expect, it, vi } from 'vitest';
import { approveBatch } from '@/lib/autopilot/service';
import { planSend } from '@/lib/autopilot/engine';

vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/autopilot/deps', () => ({ autopilotDeps: () => ({}) }));
vi.mock('@/lib/mailbox/worker', () => ({ checkRecipientDomain: vi.fn() }));
vi.mock('@/lib/autopilot/view', () => ({ getAutopilotSettings: async () => null }));
vi.mock('@/lib/autopilot/batch', () => ({
  reviewBatch: async (_deps: unknown, _userId: string, rows: unknown[]) => ({
    approved: rows,
    skipped: [],
  }),
}));
vi.mock('@/lib/autopilot/engine', () => ({ planSend: vi.fn() }));

it('returns forty approvals within the budget even if domain checks stay slow', async () => {
  vi.useFakeTimers();
  try {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      sessionId: String(i),
      version: 1,
      key: 'made-up',
    }));
    let concurrent = 0;
    let peak = 0;
    vi.mocked(planSend).mockImplementation(async () => {
      peak = Math.max(peak, ++concurrent);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      concurrent--;
      return { kind: 'dns_retry' };
    });

    const complete = vi.fn();
    const result = approveBatch('made-up-rep', rows).then(complete);
    await vi.advanceTimersByTimeAsync(4499);
    expect(complete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(complete).toHaveBeenCalledWith({ approved: 40, skipped: [] });
    expect(peak).toBe(4);
    await vi.runAllTimersAsync();
    expect(planSend).toHaveBeenCalledTimes(12);
    expect(concurrent).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
