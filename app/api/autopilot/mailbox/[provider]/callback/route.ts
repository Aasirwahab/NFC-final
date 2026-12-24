import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { fail, withRep } from '@/lib/api';
import { mailboxConnected } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { availableProviders, finishConnect, type ConnectResult } from '@/lib/mailbox';
import { isOAuthProvider, oauthCookie } from '@/lib/mailbox/cookie';

type Context = { params: Promise<{ provider: string }> };

const back = (result: ConnectResult | 'cancelled' | 'failed') =>
  NextResponse.redirect(new URL(`/settings/follow-up?mailbox=${result}`, env.NEXT_PUBLIC_APP_URL), {
    status: 303,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });

const callback = withRep(async (rep, request, context: Context) => {
  const { provider } = await context.params;
  if (!isOAuthProvider(provider) || !availableProviders().includes(provider))
    return fail('not_found', 404);
  const jar = await cookies();
  const { name, path } = oauthCookie(provider);
  const cookie = jar.get(name)?.value;
  jar.delete({ name, path }); // one try per sign-in
  const query = new URL(request.url).searchParams;
  const code = query.get('code');
  const state = query.get('state');
  if (!code || !state) return back('cancelled');
  let result: ConnectResult;
  try {
    result = await finishConnect(rep.userId, provider, { code, state, cookie });
  } catch (error) {
    // The message is ours and names no code or token.
    console.error(
      JSON.stringify({
        event: 'mailbox_connect_failed',
        provider,
        error: error instanceof Error ? error.message : 'unknown',
      }),
    );
    return back('failed');
  }
  if (result === 'connected') await mailboxConnected(rep.userId);
  return back(result);
});

/** GET /api/autopilot/mailbox/[provider]/callback: the exact address registered with the provider. */
export async function GET(request: Request, context: Context) {
  return env.AUTOPILOT_ENABLED ? callback(request, context) : fail('not_found', 404);
}
