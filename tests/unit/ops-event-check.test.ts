import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  staff: vi.fn(),
  audit: vi.fn(),
  claim: vi.fn(),
  check: vi.fn(),
  live: vi.fn(),
}));
vi.mock('@/lib/auth/staff', () => ({ requireStaff: m.staff }));
vi.mock('@/lib/ops/audit', () => ({ audit: m.audit }));
vi.mock('@/lib/security/once', () => ({ withRedis: m.claim }));
vi.mock('@/lib/search/event', () => ({ setEventLive: m.live }));
vi.mock('@/app/(ops)/ops/event-check', () => ({ checkEvent: m.check }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { checkEventAction, eventLiveAction } from '@/app/(ops)/ops/event-actions';

beforeEach(() => {
  vi.resetAllMocks();
  m.staff.mockResolvedValue({ email: 'staff@example.test' });
  m.claim.mockResolvedValue(true);
  m.check.mockResolvedValue([{ label: 'serper', ok: true, reason: 'Answered', ms: 5 }]);
  m.live.mockResolvedValue(true);
});

it('gates both controls before doing work', async () => {
  m.staff.mockRejectedValue(new Error('staff only'));
  await expect(checkEventAction()).rejects.toThrow('staff only');
  await expect(eventLiveAction()).rejects.toThrow('staff only');
  expect(m.claim).not.toHaveBeenCalled();
  expect(m.check).not.toHaveBeenCalled();
  expect(m.live).not.toHaveBeenCalled();
});

it('rate limits checks and audits completed results only as pass or fail', async () => {
  m.claim.mockResolvedValueOnce(false);
  expect(await checkEventAction()).toMatchObject({ message: 'Wait a minute and try again.' });
  expect(m.check).not.toHaveBeenCalled();
  expect(await checkEventAction()).toMatchObject({ results: [{ ok: true }] });
  expect(m.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'check_before_event',
      meta: { results: { serper: true } },
    }),
  );
});

it('rejects long event durations and audits a valid start', async () => {
  const form = new FormData();
  form.set('minutes', '721');
  await eventLiveAction(undefined, form);
  expect(m.live).not.toHaveBeenCalled();
  form.set('minutes', '60');
  await eventLiveAction(undefined, form);
  expect(m.live).toHaveBeenCalledWith(60);
  expect(m.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'event_live',
      meta: { minutes: 60 },
    }),
  );
});

it('explains Redis failure without running probes', async () => {
  m.claim.mockResolvedValueOnce(null);
  expect(await checkEventAction()).toEqual({ message: 'Redis is not answering' });
  expect(m.check).not.toHaveBeenCalled();
});
