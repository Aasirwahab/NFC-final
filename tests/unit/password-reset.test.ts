import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  check: vi.fn(async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 })),
  reset: vi.fn(async () => ({ data: {}, error: null })),
  signIn: vi.fn(async () => ({ data: { user: { email: 'a@b.co' } }, error: null })),
  getUser: vi.fn(async () => ({ data: { user: { id: 'u1' } } })),
  updateUser: vi.fn(async () => ({ error: null })),
  resend: vi.fn(async () => ({ data: {}, error: null })),
  verifyOtp: vi.fn(async (): Promise<{ error: unknown }> => ({ error: null })),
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
      verifyOtp: mocks.verifyOtp,
      resend: mocks.resend,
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
  resendSignUpCodeAction,
  signInAction,
  updatePasswordAction,
  verifyResetCodeAction,
  verifySignUpCodeAction,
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
  const failed = await requestPasswordResetAction({}, form({ email: 'a@b.co' }));

  mocks.check.mockResolvedValue({ allowed: false, degraded: false, remaining: 0, retryAfter: 9 });
  mocks.reset.mockClear();
  const blocked = await requestPasswordResetAction({}, form({ email: 'a@b.co' }));
  expect(mocks.reset).not.toHaveBeenCalled();

  expect(ok.notice).toBeTruthy();
  // The form moves on to the code step for any address, existing or not.
  expect(ok.sentTo).toBe('a@b.co');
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

it('the emailed code signs the rep in to choose a new password', async () => {
  await expect(
    verifyResetCodeAction({}, form({ email: 'a@b.co', code: ' 123 456 ' })),
  ).rejects.toThrow('REDIRECT:/update-password');
  expect(mocks.verifyOtp).toHaveBeenCalledWith({
    email: 'a@b.co',
    token: '123456',
    type: 'recovery',
  });
});

it('a wrong, expired or malformed code is refused and the rep stays on the code step', async () => {
  mocks.verifyOtp.mockResolvedValueOnce({ error: { message: 'Token has expired or is invalid' } });
  const wrong = await verifyResetCodeAction({}, form({ email: 'a@b.co', code: '000000' }));
  expect(wrong.error).toMatch(/wrong or has expired/);
  expect(wrong.sentTo).toBe('a@b.co');

  mocks.verifyOtp.mockRejectedValueOnce(new Error('network'));
  const down = await verifyResetCodeAction({}, form({ email: 'a@b.co', code: '000000' }));
  expect(down).toEqual(wrong);

  mocks.verifyOtp.mockClear();
  const letters = await verifyResetCodeAction({}, form({ email: 'a@b.co', code: 'abcdef' }));
  expect(letters.error).toBe('Enter the code from the email.');
  expect(letters.sentTo).toBe('a@b.co');
  expect(mocks.verifyOtp).not.toHaveBeenCalled();
});

it('codes cannot be guessed past the sign-in limit', async () => {
  mocks.check.mockResolvedValue({ allowed: false, degraded: false, remaining: 0, retryAfter: 9 });
  const r = await verifyResetCodeAction({}, form({ email: 'a@b.co', code: '123456' }));
  expect(r.error).toMatch(/wrong or has expired/);
  expect(mocks.verifyOtp).not.toHaveBeenCalled();
});

it('codes are also limited per email alone, whatever the IP', async () => {
  mocks.check.mockImplementation(async (...args: unknown[]) => ({
    allowed: args[0] !== 'authCodeEmail',
    degraded: false,
    remaining: 0,
    retryAfter: 9,
  }));
  const r = await verifyResetCodeAction({}, form({ email: 'A@B.co', code: '123456' }));
  expect(r.error).toMatch(/wrong or has expired/);
  expect(mocks.check).toHaveBeenCalledWith('authCodeEmail', 'a@b.co');
  expect(mocks.verifyOtp).not.toHaveBeenCalled();
});

it('the sign-up code confirms the address and signs the rep in', async () => {
  await expect(
    verifySignUpCodeAction({}, form({ email: 'a@b.co', code: '654321' })),
  ).rejects.toThrow('REDIRECT:/dashboard');
  expect(mocks.verifyOtp).toHaveBeenCalledWith({ email: 'a@b.co', token: '654321', type: 'email' });

  mocks.verifyOtp.mockResolvedValueOnce({ error: { message: 'Token has expired or is invalid' } });
  const wrong = await verifySignUpCodeAction({}, form({ email: 'a@b.co', code: '000000' }));
  expect(wrong.error).toMatch(/wrong or has expired/);
  expect(wrong.sentTo).toBe('a@b.co');
});

it('a new sign-up code answers the same whether it was sent, failed or was rate limited', async () => {
  const ok = await resendSignUpCodeAction({}, form({ email: 'a@b.co' }));
  expect(mocks.resend).toHaveBeenCalledWith({ type: 'signup', email: 'a@b.co' });
  expect(ok.sentTo).toBe('a@b.co');

  mocks.resend.mockRejectedValueOnce(new Error('boom'));
  expect(await resendSignUpCodeAction({}, form({ email: 'a@b.co' }))).toEqual(ok);

  mocks.check.mockResolvedValue({ allowed: false, degraded: false, remaining: 0, retryAfter: 9 });
  mocks.resend.mockClear();
  expect(await resendSignUpCodeAction({}, form({ email: 'a@b.co' }))).toEqual(ok);
  expect(mocks.resend).not.toHaveBeenCalled();
});

it('signing in before confirming the address points to the confirm-email page', async () => {
  mocks.signIn.mockResolvedValueOnce({
    data: { user: null as never },
    error: { code: 'email_not_confirmed', message: 'Email not confirmed' } as never,
  });
  const r = await signInAction({}, form({ email: 'a@b.co', password: 'password123' }));
  expect(r).toEqual({ error: 'Confirm your email address first.', confirmEmail: true });

  mocks.signIn.mockResolvedValueOnce({
    data: { user: null as never },
    error: { code: 'invalid_credentials', message: 'Invalid login credentials' } as never,
  });
  const bad = await signInAction({}, form({ email: 'a@b.co', password: 'password123' }));
  expect(bad.error).toBe('That email and password do not match an account.');
});
