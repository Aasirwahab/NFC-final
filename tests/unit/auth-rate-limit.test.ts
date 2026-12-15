import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  check: vi.fn(async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 })),
  signIn: vi.fn(async () => ({ data: {}, error: { message: 'bad' } })),
  signUp: vi.fn(),
  upsert: vi.fn(async () => ({ error: null })),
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
    auth: { signInWithPassword: mocks.signIn, signUp: mocks.signUp, signOut: vi.fn() },
  }),
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({ from: () => ({ upsert: mocks.upsert }) }),
}));
vi.mock('@/lib/env', () => ({ env: { STAFF_EMAILS: [] } }));
vi.mock('@/lib/auth/approval', () => ({ emailMayUseApp: async () => true }));
vi.mock('@/lib/auth/pwned', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pwned')>()),
  isPwnedPassword: mocks.pwned,
}));
vi.mock('@/lib/security/rate-limit', async () => ({
  checkRateLimit: mocks.check,
  clientIp: (h: Headers) => h.get('x-forwarded-for') ?? 'unknown',
}));

import { signInAction, signUpAction } from '@/app/(auth)/actions';
import { PWNED_PASSWORD_MESSAGE } from '@/lib/auth/pwned';

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const signInForm = () => form({ email: 'a@b.co', password: 'password123' });
const signUpForm = () => form({ fullName: 'Ann', email: 'a@b.co', password: 'password123' });
const GENERIC = 'That email and password do not match an account.';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.check.mockResolvedValue({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 });
  mocks.pwned.mockResolvedValue(false);
});

it('sign-up refuses a password found in a data breach and never calls Supabase', async () => {
  mocks.pwned.mockResolvedValueOnce(true);
  const r = await signUpAction({}, signUpForm());
  expect(r.error).toBe(PWNED_PASSWORD_MESSAGE);
  expect(mocks.signUp).not.toHaveBeenCalled();
});

it('sign-in is blocked by the limiter with the generic error and never calls Supabase', async () => {
  mocks.check.mockResolvedValueOnce({
    allowed: false,
    degraded: false,
    remaining: 0,
    retryAfter: 9,
  });
  const r = await signInAction({}, signInForm());
  expect(r.error).toBe(GENERIC);
  expect(mocks.signIn).not.toHaveBeenCalled();
  expect(mocks.check).toHaveBeenCalledWith('authSignIn', '1.2.3.4');
});

it('sign-in also limits per IP and email', async () => {
  await signInAction({}, signInForm());
  expect(mocks.check).toHaveBeenCalledWith('authSignInEmail', '1.2.3.4:a@b.co');
});

it('sign-up is blocked by the limiter', async () => {
  mocks.check.mockResolvedValueOnce({
    allowed: false,
    degraded: false,
    remaining: 0,
    retryAfter: 9,
  });
  const r = await signUpAction({}, signUpForm());
  expect(r.error).toBeTruthy();
  expect(mocks.signUp).not.toHaveBeenCalled();
});

it('sign-up hides the raw provider error', async () => {
  mocks.signUp.mockResolvedValue({ data: {}, error: { message: 'User already registered' } });
  const r = await signUpAction({}, signUpForm());
  expect(r.error).toBe('Could not create the account.');
});

it('sign-up skips the profile upsert for an existing account (no identities)', async () => {
  mocks.signUp.mockResolvedValue({
    data: { user: { id: 'u1', identities: [] }, session: null },
    error: null,
  });
  const r = await signUpAction({}, signUpForm());
  expect(mocks.upsert).not.toHaveBeenCalled();
  expect(r.notice).toBeTruthy();
});
