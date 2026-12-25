import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { fail, withRep } from '@/lib/api';
import { env } from '@/lib/env';
import { availableProviders, startConnect } from '@/lib/mailbox';
import { isOAuthProvider, oauthCookie } from '@/lib/mailbox/cookie';

type Context = { params: Promise<{ provider: string }> };

const connect = withRep(async (rep, request, context: Context) => {
  const { provider } = await context.params;
  if (!isOAuthProvider(provider) || !availableProviders().includes(provider))
    return fail('not_found', 404);
  // Another site may link here, but not start a sign-in on the rep's behalf.
  if (!['same-origin', 'none', null].includes(request.headers.get('sec-fetch-site')))
    return fail('forbidden', 403);
  const start = startConnect(rep.userId, provider);
  if (!start) return fail('not_found', 404);
  (await cookies()).set({
    ...oauthCookie(provider),
    value: start.cookie,
    httpOnly: true,
    secure: env.NEXT_PUBLIC_APP_URL.startsWith('https:'),
    sameSite: 'lax', // it must come back with the redirect from Google or Microsoft
    maxAge: start.maxAgeSeconds,
  });
  const where = oauthCookie(provider);
  const jar = await cookies();
  jar.set({
    ...where,
    name: where.name + '_welcome',
    value: new URL(request.url).searchParams.get('from') === 'welcome' ? '1' : '0',
    httpOnly: true,
    secure: env.NEXT_PUBLIC_APP_URL.startsWith('https:'),
    sameSite: 'lax',
    maxAge: start.maxAgeSeconds,
  });
  return NextResponse.redirect(start.url, {
    status: 303,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
});

/** GET /api/autopilot/mailbox/[provider]/connect: off to the provider's own sign-in page. */
export async function GET(request: Request, context: Context) {
  return env.AUTOPILOT_ENABLED ? connect(request, context) : fail('not_found', 404);
}
