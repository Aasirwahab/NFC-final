import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ del: vi.fn(), signOut: vi.fn(async () => ({})) }));
vi.mock('next/headers', () => ({ cookies: async () => ({ delete: mocks.del }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock('@/lib/db/server', () => ({
  createAuthClient: async () => ({ auth: { signOut: mocks.signOut } }),
}));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/env', () => ({ env: { STAFF_EMAILS: [] } }));

import { signOutAction } from '@/app/(auth)/actions';

it('clears the rep-device cookie on sign-out', async () => {
  await expect(signOutAction()).rejects.toThrow('REDIRECT:/sign-in');
  expect(mocks.signOut).toHaveBeenCalled();
  expect(mocks.del).toHaveBeenCalledWith('taplead_rep_device');
});
it('does not claim success when sign out fails', async () => {
  mocks.signOut.mockResolvedValueOnce({ error: new Error('offline') });
  await expect(signOutAction()).rejects.toThrow('Sign out failed');
});
