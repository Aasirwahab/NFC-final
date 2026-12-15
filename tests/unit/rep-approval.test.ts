import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const mocks = vi.hoisted(() => ({
  approved: new Set<string>(),
  lookupError: null as { code: string } | null,
  lookups: [] as string[],
  staff: ['staff@insignar.com'],
  user: null as { id: string; email: string; email_confirmed_at?: string } | null,
  signUp: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, degraded: false, remaining: 5, retryAfter: 0 }),
  clientIp: () => 'unknown',
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock('@/lib/env', () => ({
  env: {
    STAFF_EMAILS: mocks.staff,
    NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:1',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'x',
  },
}));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: mocks.user }, error: null }),
      signUp: mocks.signUp,
    },
  }),
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <T>(fn: T) => fn,
}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: (table: string) => {
      if (table === 'profiles') return { upsert: mocks.upsert };
      return {
        select: () => ({
          eq: (_c: string, email: string) => ({
            maybeSingle: async () => {
              mocks.lookups.push(email);
              return {
                data: mocks.approved.has(email) ? { approved_at: 'x' } : null,
                error: mocks.lookupError,
              };
            },
          }),
        }),
      };
    },
  }),
}));

vi.mock('@/lib/auth/pwned', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pwned')>()),
  isPwnedPassword: async () => false,
}));

import { signUpAction } from '@/app/(auth)/actions';
import AwaitingApprovalPage from '@/app/(auth)/awaiting-approval/page';
import { mayUseApp } from '@/lib/auth/approval';
import { INVITE_ONLY_MESSAGE } from '@/lib/auth/access-copy';
import { getRep, requireRep } from '@/lib/db/server';
import { withRep } from '@/lib/api';

function form(email: string) {
  const f = new FormData();
  f.set('fullName', 'Test Rep');
  f.set('email', email);
  f.set('password', 'a-long-password-1');
  return f;
}

beforeEach(() => {
  mocks.approved.clear();
  mocks.lookupError = null;
  mocks.lookups.length = 0;
  mocks.user = null;
  mocks.signUp.mockReset();
  mocks.upsert.mockReset().mockResolvedValue({ error: null });
});

describe('mayUseApp (pure rule)', () => {
  it('staff pass without a lookup; blank fails closed', async () => {
    const lookup = vi.fn(async () => false);
    expect(await mayUseApp(' Staff@Insignar.com ', ['staff@insignar.com'], lookup)).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
    expect(await mayUseApp('', [], lookup)).toBe(false);
    expect(await mayUseApp(null, [], lookup)).toBe(false);
  });

  it('looks up everyone else by lower-cased email', async () => {
    const lookup = vi.fn(async () => true);
    expect(await mayUseApp(' Rep@Example.com ', [], lookup)).toBe(true);
    expect(lookup).toHaveBeenCalledWith('rep@example.com');
  });
});

describe('signUpAction', () => {
  it('refuses an unapproved email with the invitation-only message, never calling Auth', async () => {
    const r = await signUpAction({}, form('nobody@example.com'));
    expect(r.error).toBe(INVITE_ONLY_MESSAGE);
    expect(r.requestAccess).toBe(true);
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it('gives the same answer for an email that has requested but is not approved', async () => {
    // A pending request has no approved_at, so it looks identical to no request.
    const r = await signUpAction({}, form('pending@example.com'));
    expect(r).toEqual({ error: INVITE_ONLY_MESSAGE, requestAccess: true });
  });

  it('allows an approved email', async () => {
    mocks.approved.add('rep@example.com');
    mocks.signUp.mockResolvedValue({ data: { user: { id: 'u1' }, session: null }, error: null });
    const r = await signUpAction({}, form('Rep@Example.com'));
    expect(mocks.signUp).toHaveBeenCalled();
    expect(r.notice).toMatch(/emailed you a code/);
    expect(r.sentTo).toBe('Rep@Example.com');
  });

  it('allows a staff email without any approval row', async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: 'u2' }, session: null }, error: null });
    await signUpAction({}, form('staff@insignar.com'));
    expect(mocks.signUp).toHaveBeenCalled();
    expect(mocks.lookups).toHaveLength(0);
  });
});

describe('use-time gate', () => {
  const handler = vi.fn(async () => Response.json({ ok: true }));
  const route = withRep(handler);
  beforeEach(() => handler.mockClear());

  it('returns 403 not_approved for a signed-in but unapproved user', async () => {
    mocks.user = {
      id: 'u3',
      email: 'direct-signup@example.com',
      email_confirmed_at: '2026-12-01T00:00:00Z',
    };
    const res = await route(new Request('http://x/api/events'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'not_approved' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('logs a failed approval lookup, returns 503, and shows retry copy on the awaiting page', async () => {
    mocks.user = {
      id: 'u3',
      email: 'rep@example.com',
      email_confirmed_at: '2026-12-01T00:00:00Z',
    };
    mocks.lookupError = { code: 'XX000' };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await route(new Request('http://x/api/events'));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'approval_unavailable' });
      expect(handler).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith(
        JSON.stringify({ event: 'approval_lookup_failed', code: 'XX000' }),
      );
      await expect(requireRep()).rejects.toThrow('REDIRECT:/awaiting-approval');
      expect(renderToStaticMarkup(await AwaitingApprovalPage())).toMatch(/try again shortly/i);
      expect(await signUpAction({}, form('rep@example.com'))).toEqual({
        error: expect.stringMatching(/try again shortly/i),
      });
      expect(mocks.signUp).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it('still returns 401 when signed out, and runs for approved and staff users', async () => {
    expect((await route(new Request('http://x/api/events'))).status).toBe(401);

    mocks.user = { id: 'u4', email: 'rep@example.com', email_confirmed_at: '2026-12-01T00:00:00Z' };
    mocks.approved.add('rep@example.com');
    expect((await route(new Request('http://x/api/events'))).status).toBe(200);

    mocks.user = {
      id: 'u5',
      email: 'staff@insignar.com',
      email_confirmed_at: '2026-12-01T00:00:00Z',
    };
    expect((await route(new Request('http://x/api/events'))).status).toBe(200);
  });

  it('refuses an approved address whose owner has not confirmed it yet', async () => {
    // Otherwise anyone could sign up with an approved person's email and get in.
    mocks.user = { id: 'u6', email: 'rep@example.com' };
    mocks.approved.add('rep@example.com');
    expect((await route(new Request('http://x/api/events'))).status).toBe(403);
    await expect(requireRep()).rejects.toThrow('REDIRECT:/awaiting-approval');
  });

  it('sends an unapproved user to the awaiting page from pages and actions', async () => {
    mocks.user = { id: 'u3', email: 'direct-signup@example.com' };
    await expect(requireRep()).rejects.toThrow('REDIRECT:/awaiting-approval');
  });

  it('leaves prospect-facing identity lookups alone: getRep makes no approval query', async () => {
    mocks.user = { id: 'u3', email: 'direct-signup@example.com' };
    expect(await getRep()).toEqual({
      userId: 'u3',
      email: 'direct-signup@example.com',
      confirmedEmail: null,
    });
    expect(mocks.lookups).toHaveLength(0);
  });
});
