import { randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { fail } from '@/lib/api';
import { screenCookieName, screenSessionId } from '@/lib/cards/screen-access';
import { getRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE, shouldRecordTap } from '@/lib/domain/audience';
import { isValidCode, normaliseCode } from '@/lib/domain/codes';
import { env } from '@/lib/env';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

/** Only the browser whose credential binds the session can open the brief. */
export async function GET(request: NextRequest, context: { params: Promise<{ code: string }> }) {
  const code = normaliseCode((await context.params).code);
  const ip = clientIp(request.headers);
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return fail('not_found', 404);
  };
  if (!isValidCode(code)) return miss();
  if (
    request.method !== 'GET' ||
    request.headers.has('sec-purpose') ||
    request.headers.get('purpose') === 'prefetch'
  )
    return fail('not_found', 404);

  const binding = request.nextUrl.searchParams.get('bind');
  const limit = await checkRateLimit('screenScan', `${binding ? 'bind' : 'open'}:${ip}`);
  if (!limit.allowed) return fail('rate_limited', 429);

  const db = serviceClient();
  const { data: card, error: cardError } = await db
    .from('cards')
    .select('user_id, status, screen_issued_at')
    .eq('code', code)
    .maybeSingle();
  if (cardError) return fail('temporarily_unavailable', 503);
  // A retired code looks the same as an unknown one.
  if (!card?.screen_issued_at || card.status === 'voided') return miss();

  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
  const landing = new URL(`/c/${code}?src=qr`, env.NEXT_PUBLIC_APP_URL);
  const response = NextResponse.redirect(landing, { headers });
  if (card.status !== 'available') return response;

  const rep = await getRep();
  const ownerDevice =
    rep?.userId === card.user_id || request.cookies.get(REP_DEVICE_COOKIE)?.value === card.user_id;
  if (
    !shouldRecordTap({
      audience: 'prospect',
      userAgent: request.headers.get('user-agent'),
      firstInWindow: true,
      ownerDevice,
    })
  )
    return response;

  // Each attempt has its own cookie, so a delayed prepare response cannot replace
  // the proof of a winning attempt, even in the same browser.
  if (binding === null) {
    const proof = randomBytes(32).toString('hex');
    const candidate = screenSessionId(code, proof)!;
    const prepare = NextResponse.redirect(new URL(`/c/${code}/scan?bind=${candidate}`, landing), {
      headers,
    });
    prepare.cookies.set(screenCookieName(code, candidate), proof, {
      httpOnly: true,
      sameSite: 'lax',
      secure: landing.protocol === 'https:',
      path: '/',
      maxAge: 365 * 24 * 60 * 60,
    });
    return prepare;
  }

  const proof = request.cookies.get(screenCookieName(code, binding))?.value;
  if (screenSessionId(code, proof) !== binding) return fail('cookies_required', 400);

  const { data: session, error } = await db.rpc('tap_register_card', {
    p_session_id: binding,
    p_code: code,
    p_user_id: card.user_id,
    p_registered_by: 'prospect_tap',
  });
  if (error?.message === 'card_already_assigned' || error?.message === 'screen_qr_expired') {
    response.cookies.delete(screenCookieName(code, binding));
    return response;
  }
  if (error || !session) return fail('temporarily_unavailable', 503);
  return response;
}
