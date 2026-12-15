import { fail, json, withRep } from '@/lib/api';
import { isValidCode, normaliseCode } from '@/lib/domain/codes';
import { serviceClient } from '@/lib/db/service';
import { screenQrExpiresAt, type ScreenQrStatus } from '@/lib/cards/screen';
import { checkRateLimit } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

export const GET = withRep(
  async (rep, _request, context: { params: Promise<{ code: string }> }) => {
    const code = normaliseCode((await context.params).code);
    if (!isValidCode(code)) return fail('invalid_request', 400);
    const limit = await checkRateLimit('landingStatus', `screen:${rep.userId}`);
    if (!limit.allowed) return fail('rate_limited', 429);

    const db = serviceClient();
    const { data: card, error } = await db
      .from('cards')
      .select('id, status, screen_issued_at')
      .eq('code', code)
      .eq('user_id', rep.userId)
      .maybeSingle();
    if (error) throw new Error('screen_qr_status_failed');
    if (!card?.screen_issued_at) return fail('not_found', 404);

    const { data: session, error: sessionError } = await db
      .from('sessions')
      .select('id')
      .eq('card_id', card.id)
      .eq('user_id', rep.userId)
      .eq('status', 'active')
      .maybeSingle();
    if (sessionError) throw new Error('screen_qr_status_failed');
    // Binding is the scan. The subsequent view-counter write can finish later.
    const status: ScreenQrStatus = session
      ? { status: 'scanned', sessionId: session.id }
      : card.status !== 'available' || Date.now() >= screenQrExpiresAt(card.screen_issued_at)
        ? { status: 'expired' }
        : { status: 'waiting' };
    return json(status, { headers: { 'cache-control': 'no-store' } });
  },
);

export const DELETE = withRep(
  async (rep, _request, context: { params: Promise<{ code: string }> }) => {
    const code = normaliseCode((await context.params).code);
    if (!isValidCode(code)) return fail('invalid_request', 400);

    // A direct write is safe here: it touches one card that is still `available`, which has no
    // session or prospect data, takes only that row's lock and waits for nothing else, so it
    // cannot join a cycle with the advisory-lock paths (registration flips the status under the
    // same row lock). Only an unassigned card is voided; `closed: false` tells the app a scan won the race.
    const { data, error } = await serviceClient()
      .from('cards')
      .update({ status: 'voided' })
      .eq('code', code)
      .eq('user_id', rep.userId)
      .eq('status', 'available')
      .not('screen_issued_at', 'is', null)
      .select('id');
    if (error) return fail('temporarily_unavailable', 503);
    return json({ closed: data.length > 0 }, { headers: { 'cache-control': 'no-store' } });
  },
);
