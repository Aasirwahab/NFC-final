import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  requeue: vi.fn(),
  on: vi.fn(),
  rep: vi.fn(),
}));

vi.mock('@/lib/enrich/email/store', () => ({ emailFinderOn: () => false }));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: mocks.rep }));
vi.mock('@/lib/enrich/person/deps', () => ({
  confirmLeadProfileName: mocks.confirm,
  removeLeadProfile: vi.fn(),
  requeuePitchForProfile: mocks.requeue,
}));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: mocks.on }));
vi.mock('@/lib/security/origin', () => ({ sameOrigin: () => true }));

import { POST } from '@/app/api/sessions/[id]/profile/route';

const ID = '11111111-1111-4111-8111-111111111111';
const call = () =>
  POST(
    new Request(`http://localhost/api/sessions/${ID}/profile`, {
      method: 'POST',
      headers: { origin: 'http://localhost' },
    }),
    { params: Promise.resolve({ id: ID }) },
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rep.mockResolvedValue({ userId: 'u1', email: 'a@b.co' });
  mocks.on.mockReturnValue(true);
  mocks.confirm.mockResolvedValue({ confirmed: 'Zaidh Zameer' });
  mocks.requeue.mockResolvedValue(true);
});

describe('POST /api/sessions/[id]/profile', () => {
  it('confirms the name for the signed-in rep and re-queues the pitch', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, requeued: true, name: 'Zaidh Zameer' });
    expect(mocks.confirm).toHaveBeenCalledWith('u1', ID);
    expect(mocks.requeue).toHaveBeenCalledWith(ID, 'u1');
  });

  it('rejects a signed-out caller', async () => {
    mocks.rep.mockResolvedValue(null);
    expect((await call()).status).toBeGreaterThanOrEqual(401);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('is 404 for another rep’s lead or a removed profile, and re-queues nothing', async () => {
    mocks.confirm.mockResolvedValue('not_found');
    expect((await call()).status).toBe(404);
    expect(mocks.requeue).not.toHaveBeenCalled();
  });

  it('is 409 and re-queues nothing when the lead changed under the confirm', async () => {
    mocks.confirm.mockResolvedValue('changed');
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'lead_changed' });
    expect(mocks.requeue).not.toHaveBeenCalled();
  });

  it('two concurrent confirms re-queue once: only the one that changed the row', async () => {
    mocks.confirm
      .mockResolvedValueOnce({ confirmed: 'Zaidh Zameer' })
      .mockResolvedValueOnce('changed');
    const [a, b] = await Promise.all([call(), call()]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(mocks.requeue).toHaveBeenCalledTimes(1);
  });

  it('is 404 when lookups are switched off', async () => {
    mocks.on.mockReturnValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('still confirms when the pitch cannot be re-queued', async () => {
    mocks.requeue.mockResolvedValue(false);
    expect(await (await call()).json()).toMatchObject({ ok: true, requeued: false });
  });
});
