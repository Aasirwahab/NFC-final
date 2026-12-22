import 'server-only';
import { cache } from 'react';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AWAITING_APPROVAL_PATH } from '@/lib/auth/access-copy';
import { repMayUseApp } from '@/lib/auth/approval';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { env } from '@/lib/env';

/**
 * The request-scoped Supabase client, used for ONE job: establishing who the
 * signed-in rep is.
 *
 * It carries the anon key, so it grants nothing through RLS beyond the rep's own
 * rows — and in practice nothing at all, because every read and write the
 * application performs goes through the service client below. Rule §9.2: the
 * browser never talks to Supabase directly, and neither does anything holding a
 * key a browser could have.
 *
 * A new client must be created per request: the library delivers cache-control
 * headers with the first cookie write only, and reusing one across requests
 * would leave later responses without them.
 */
export async function createAuthClient(authHeaders?: Headers) {
  const cookieStore = await cookies();

  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet, headers) {
        if (authHeaders) {
          for (const [key, value] of Object.entries(headers ?? {})) {
            authHeaders.set(key, value);
          }
        }
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Cookies are read-only in Server Components. The proxy has already
          // refreshed the session for pages.
        }
      },
    },
  });
}

export type RepIdentity = {
  userId: string;
  email: string;
  /**
   * The email only once the person has confirmed it, else null. Approval is
   * matched on this, never on `email`: otherwise anyone could sign up with an
   * approved person's address and be let in before confirming it.
   */
  confirmedEmail?: string | null;
};

/**
 * The signed-in rep, or null. Always verified against the auth server rather than
 * decoded from the cookie: a cookie is attacker-supplied input.
 */
async function loadRep(authHeaders?: Headers): Promise<RepIdentity | null> {
  const supabase = await createAuthClient(authHeaders);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) return null;
  if (authHeaders) {
    // The API handler takes over the proxy's browser marker too.
    const cookieStore = await cookies();
    if (cookieStore.get(REP_DEVICE_COOKIE)?.value !== user.id) {
      cookieStore.set(REP_DEVICE_COOKIE, user.id, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 400 * 24 * 60 * 60,
      });
      authHeaders.set('Cache-Control', 'private, no-store');
    }
  }
  return {
    userId: user.id,
    email: user.email ?? '',
    confirmedEmail: user.email_confirmed_at ? (user.email ?? null) : null,
  };
}

/**
 * Memoised for the length of one server render: the layout and the page both ask
 * who is signed in, and each ask is a round trip to the auth server. One request,
 * one check. Outside a render (route handlers) it simply calls through.
 */
export const getRep = cache(loadRep);

/**
 * The same, but for pages and actions that cannot proceed without a rep. Throws
 * rather than returning null so a missing check is a crash in development, not a
 * silent query scoped to `undefined`.
 *
 * Early access is invitation-only: a signed-in person who has not been approved
 * (and is not staff) is sent to the "awaiting approval" page. This is the one
 * place the page/action side checks it; `withRep` does the same for API routes.
 * `getRep` stays a plain identity lookup so prospect-facing pages are untouched.
 */
export async function requireRep(): Promise<RepIdentity> {
  const rep = await getRep();
  if (!rep) throw new Error('unauthenticated');
  if (!(await repMayUseApp(rep.confirmedEmail ?? ''))) redirect(AWAITING_APPROVAL_PATH);
  return rep;
}
