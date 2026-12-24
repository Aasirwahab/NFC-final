import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { fail, withRep } from '@/lib/api';
import { mailboxConnected, saveSettings } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { availableProviders, finishConnect, type ConnectResult } from '@/lib/mailbox';
import { isOAuthProvider, oauthCookie } from '@/lib/mailbox/cookie';

type Context = { params: Promise<{ provider: string }> };

const callback = withRep(async (rep, request, context: Context) => {
  const { provider } = await context.params;
  if (!isOAuthProvider(provider) || !availableProviders().includes(provider))
    return fail('not_found', 404);
  const jar = await cookies();
  const { name, path } = oauthCookie(provider);
  const welcome = env.ONBOARDING_ENABLED && jar.get(name + '_welcome')?.value === '1';
  jar.delete({ name: name + '_welcome', path });
  const back = (result: ConnectResult | 'cancelled' | 'failed') =>
    NextResponse.redirect(
      new URL(
        `${welcome ? '/welcome' : '/settings/follow-up'}?mailbox=${result}`,
        env.NEXT_PUBLIC_APP_URL,
      ),
      {
        status: 303,
        headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
      },
    );

  const cookie = jar.get(name)?.value;
  jar.delete({ name, path }); // one try per sign-in
  const query = new URL(request.url).searchParams;
  const code = query.get('code');
  const state = query.get('state');
  if (!code || !state) return back('cancelled');
  let result: ConnectResult;
  try {
    result = await finishConnect(rep.userId, provider, { code, state, cookie });
  } catch {
    console.error(
      JSON.stringify({
        event: 'mailbox_connect_failed',
        provider,
      }),
    );
    return back('failed');
  }
  if (result === 'connected') {
    await mailboxConnected(rep.userId);
    // Setup offers "Follow-ups that send themselves", so connecting there is switching it on.
    if (welcome) await saveSettings(rep.userId, { enabled: true });
  }
  return back(result);
});

/** GET /api/autopilot/mailbox/[provider]/callback: the exact address registered with the provider. */
export async function GET(request: Request, context: Context) {
  return env.AUTOPILOT_ENABLED ? callback(request, context) : fail('not_found', 404);
}
