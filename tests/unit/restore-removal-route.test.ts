import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rep: { userId: 'u1' } as { userId: string } | null,
  rpc: vi.fn(),
}));

vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => state.rep }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://x' } }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: state.rpc }) }));

import { POST } from '@/app/api/prospect-removals/[id]/restore/route';

const ID = '0b0e1f4e-6f2a-4b0a-8d0c-3f5b8f1a2c3d';
const call = async (id = ID, origin: string | null = 'https://x') => {
  const res = await POST(
    new Request(`https://x/api/prospect-removals/${id}/restore`, {
      method: 'POST',
      headers: origin ? { origin } : {},
    }),
    { params: Promise.resolve({ id }) },
  );
  return [res.status, await res.json()];
};

beforeEach(() => {
  state.rep = { userId: 'u1' };
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null });
});

it('restores for the signed-in rep, passing their own id', async () => {
  expect(await call()).toEqual([200, { restored: true }]);
  expect(state.rpc).toHaveBeenCalledWith('restore_prospect_removal', {
    p_removal_id: ID,
    p_user_id: 'u1',
  });
});

it('answers 404 when the database refuses: another rep, or past the seven days', async () => {
  state.rpc.mockResolvedValue({ data: false, error: null });
  expect((await call())[0]).toBe(404);
});

it('refuses a malformed id and another origin before touching the database', async () => {
  expect((await call('not-a-uuid'))[0]).toBe(404);
  expect((await call(ID, 'https://evil.example'))[0]).toBe(403);
  expect((await call(ID, null))[0]).toBe(403);
  expect(state.rpc).not.toHaveBeenCalled();
});

it('needs a signed-in rep', async () => {
  state.rep = null;
  expect((await call())[0]).toBe(401);
  expect(state.rpc).not.toHaveBeenCalled();
});
