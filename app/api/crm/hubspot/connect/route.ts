import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { fail, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { sealState, stateCookie, stateDigest, stateNonce, stateSeconds } from '@/lib/crm/crypto';
import { callbackUrl, crmProvider, crmReady } from '@/lib/crm/runtime';

const connect = withRep(async (rep, request) => {
  if (!['same-origin', 'none', null].includes(request.headers.get('sec-fetch-site')))
    return fail('forbidden', 403);
  const provider = crmProvider();
  const secret = env.CRM_SECRET_KEY;
  if (!provider || !secret) return fail('not_found', 404);
  const state = stateNonce();
  const { error } = await serviceClient()
    .from('crm_oauth')
    .upsert({
      user_id: rep.userId,
      nonce: stateDigest(state),
      expires_at: new Date(Date.now() + stateSeconds * 1000).toISOString(),
      consumed: false,
    });
  if (error) return fail('crm_connect_failed', 503);
  (await cookies()).set({
    ...stateCookie,
    value: sealState(secret, rep.userId, state),
    httpOnly: true,
    secure: env.NEXT_PUBLIC_APP_URL.startsWith('https:'),
    sameSite: 'lax',
    maxAge: stateSeconds,
  });
  return NextResponse.redirect(provider.authorize(state, callbackUrl()), {
    status: 303,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
});

export async function GET(request: Request) {
  return crmReady() ? connect(request) : fail('not_found', 404);
}
