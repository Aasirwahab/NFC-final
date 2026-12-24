import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ remove: vi.fn(), requeue: vi.fn(), on: vi.fn() }));

vi.mock('@/lib/enrich/email/store', () => ({ emailFinderOn: () => false }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
vi.mock('@/lib/enrich/person/deps', () => ({
  removeLeadProfile: mocks.remove,
  requeuePitchForProfile: mocks.requeue,
}));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: mocks.on }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: () => true }));

import { DELETE } from '@/app/api/sessions/[id]/profile/route';

const ID = '11111111-1111-4111-8111-111111111111';
const call = () =>
  DELETE(
    new Request(`http://localhost/api/sessions/${ID}/profile`, {
      method: 'DELETE',
      headers: { origin: 'http://localhost' },
    }),
    { params: Promise.resolve({ id: ID }) },
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.on.mockReturnValue(true);
  mocks.remove.mockResolvedValue(true);
  mocks.requeue.mockResolvedValue(true);
});

describe('DELETE /api/sessions/[id]/profile', () => {
  it('removes the facts and re-queues the pitch', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, requeued: true });
    expect(mocks.remove).toHaveBeenCalledWith('u1', ID);
    expect(mocks.requeue).toHaveBeenCalledWith(ID, 'u1');
  });

  it('still removes stored facts when the lookup feature is switched off', async () => {
    mocks.on.mockReturnValue(false);
    const res = await call();
    expect(res.status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith('u1', ID);
    // The re-queue is decided inside requeuePitchForProfile (plan step), not by the lookup switch.
    expect(mocks.on).not.toHaveBeenCalled();
  });

  it('is 404 for a lead that is not the rep’s, and re-queues nothing', async () => {
    mocks.remove.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.requeue).not.toHaveBeenCalled();
  });

  it('still removes when the pitch cannot be re-queued', async () => {
    mocks.requeue.mockResolvedValue(false);
    expect(await (await call()).json()).toEqual({ ok: true, requeued: false });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });
});
