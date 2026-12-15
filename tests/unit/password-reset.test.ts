import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  check: vi.fn(async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 })),
  reset: vi.fn(async () => ({ data: {}, error: null })),
  signIn: vi.fn(async () => ({ data: { user: { email: 'a@b.co' } }, error: null })),
  getUser: vi.fn(async () => ({ data: { user: { id: 'u1' } } })),
  updateUser: vi.fn(async () => ({ error: null })),
  pwned: vi.fn(async (): Promise<boolean | null> => false),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ delete: vi.fn() }),
  headers: async () => new Headers({ 'x-forwarded-for': '1.2.3.4' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock('@/lib/db/server', () => ({
  createAuthClient: async () => ({
    auth: {
      resetPasswordForEmail: mocks.reset,
      signInWithPassword: mocks.signIn,
      getUser: mocks.getUser,
      updateUser: mocks.updateUser,
    },
  }),
}));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/env', () => ({
  env: { STAFF_EMAILS: [], NEXT_PUBLIC_APP_URL: 'https://app.example.com/' },
}));
vi.mock('@/lib/auth/approval', () => ({ emailMayUseApp: async () => true }));
vi.mock('@/lib/auth/pwned', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pwned')>()),
  isPwnedPassword: mocks.pwned,
}));
vi.mock('@/lib/security/rate-limit', async () => ({
  checkRateLimit: mocks.check,
  clientIp: (h: Headers) => h.get('x-forwarded-for') ?? 'unknown',
}));

import {
  requestPasswordResetAction,
  signInAction,
  updatePasswordAction,
} from '@/app/(auth)/actions';
import { PWNED_PASSWORD_MESSAGE } from '@/lib/auth/pwned';

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.check.mockResolvedValue({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 });
  mocks.pwned.mockResolvedValue(false);
});

it('a new password found in a data breach is refused before Supabase is asked', async () => {
  mocks.pwned.mockResolvedValueOnce(true);
  const r = await updatePasswordAction(
    {},
    form({ password: 'longenough1', confirm: 'longenough1' }),
  );
  expect(r.error).toBe(PWNED_PASSWORD_MESSAGE);
  expect(mocks.updateUser).not.toHaveBeenCalled();

  // The check being unavailable (null) never blocks a reset.
  mocks.pwned.mockResolvedValueOnce(null);
  await expect(
    updatePasswordAction({}, form({ password: 'longenough1', confirm: 'longenough1' })),
  ).rejects.toThrow('REDIRECT:/dashboard');
});

it('password reset answers the same whether the address exists, errors, or is rate limited', async () => {
  const ok = await requestPasswordResetAction({}, form({ email: 'a@b.co' }));
  expect(mocks.reset).toHaveBeenCalledWith('a@b.co', {
    redirectTo: 'https://app.example.com/update-password/confirm',
  });

  mocks.reset.mockRejectedValueOnce(new Error('boom'));
  const failed = await requestPasswordResetAction({}, form({ email: 'nobody@b.co' }));

  mocks.check.mockResolvedValue({ allowed: false, degraded: false, remaining: 0, retryAfter: 9 });
  mocks.reset.mockClear();
  const blocked = await requestPasswordResetAction({}, form({ email: 'a@b.co' }));
  expect(mocks.reset).not.toHaveBeenCalled();

  expect(ok.notice).toBeTruthy();
  expect(failed).toEqual(ok);
  expect(blocked).toEqual(ok);
});

it('choosing a new password needs a session and matching passwords', async () => {
  expect(
    (await updatePasswordAction({}, form({ password: 'short', confirm: 'short' }))).error,
  ).toBe('Use at least 10 characters.');
  expect(
    (await updatePasswordAction({}, form({ password: 'longenough1', confirm: 'longenough2' })))
      .error,
  ).toBe('The two passwords do not match.');

  mocks.getUser.mockResolvedValueOnce({ data: { user: null as never } });
  expect(
    (await updatePasswordAction({}, form({ password: 'longenough1', confirm: 'longenough1' })))
      .error,
  ).toMatch(/expired/);
  expect(mocks.updateUser).not.toHaveBeenCalled();

  await expect(
    updatePasswordAction({}, form({ password: 'longenough1', confirm: 'longenough1' })),
  ).rejects.toThrow('REDIRECT:/dashboard');
});

it('sign-in returns to the original same-origin path, and ignores any other', async () => {
  const go = (next: string) =>
    signInAction({}, form({ email: 'a@b.co', password: 'password123', next }));
  await expect(go('/sessions/abc/edit?x=1')).rejects.toThrow('REDIRECT:/sessions/abc/edit?x=1');
  await expect(go('//evil.com')).rejects.toThrow('REDIRECT:/dashboard');
  await expect(go('https://evil.com')).rejects.toThrow('REDIRECT:/dashboard');
  await expect(go('/\\evil.com')).rejects.toThrow('REDIRECT:/dashboard');
});
