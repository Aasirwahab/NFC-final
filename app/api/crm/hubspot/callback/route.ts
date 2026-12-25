import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { fail, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { encryptTokens, stateCookie, stateDigest, validatesState } from '@/lib/crm/crypto';
import { callbackUrl, crmProvider, crmReady } from '@/lib/crm/runtime';

const callback = withRep(async (rep, request) => {
  const back = (result: 'connected' | 'cancelled' | 'failed') =>
    NextResponse.redirect(new URL('/settings/crm?hubspot=' + result, env.NEXT_PUBLIC_APP_URL), {
      status: 303,
      headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
    });
  const provider = crmProvider();
  const secret = env.CRM_SECRET_KEY;
  if (!provider || !secret) return fail('not_found', 404);

  try {
    const query = new URL(request.url).searchParams;
    const code = query.get('code');
    const state = query.get('state');
    const jar = await cookies();
    const cookie = jar.get(stateCookie.name)?.value;
    if (!state || !validatesState(secret, rep.userId, state, cookie)) return back('failed');
    jar.delete(stateCookie);
    const db = serviceClient();
    const nonce = stateDigest(state);
    const consumed = await db.rpc('crm_consume_state', { p_user_id: rep.userId, p_nonce: nonce });
    if (consumed.error || !consumed.data) return back('failed');
    if (!code) return back('cancelled');
    const tokens = await provider.exchange(code, callbackUrl());
    const saved = await db.rpc('crm_connect', {
      p_user_id: rep.userId,
      p_nonce: nonce,
      p_account_id: tokens.account,
      p_cipher: encryptTokens(secret, rep.userId, tokens),
    });
    return back(!saved.error && saved.data ? 'connected' : 'failed');
  } catch {
    // Neither the callback URL nor the provider response belongs in logs.
    return back('failed');
  }
});

export async function GET(request: Request) {
  return crmReady() ? callback(request) : fail('not_found', 404);
}
