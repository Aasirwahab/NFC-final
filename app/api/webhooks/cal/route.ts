import { fail, json } from '@/lib/api';
import { readCalWebhook } from '@/lib/booking/cal';
import { verifyCalSignature } from '@/lib/booking/signature';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

/**
 * POST /api/webhooks/cal — Cal.com booking webhook (spec §19.1).
 *
 *   - Rate limited per IP first, then the signature is verified, against the RAW body.
 *   - Idempotent on (provider, provider_event_id): a replayed delivery updates
 *     rather than duplicates (record_booking).
 *   - Cancellations and reschedules update status rather than deleting the row.
 *   - Returns 200 quickly. Events this product does not track are acknowledged
 *     and ignored, so Cal.com does not keep retrying them.
 *
 * No confirmation email is sent from here: Cal.com already confirms the booking
 * to both sides, and a second copy from us would read as a mistake.
 */
export const dynamic = 'force-dynamic';

/** A booking payload is a few KB. Anything near this is not Cal.com. */
const MAX_BODY_BYTES = 256 * 1024;

export async function POST(request: Request) {
  if (!env.CAL_WEBHOOK_SECRET) return fail('webhook_not_configured', 503);

  // Before reading the body or computing an HMAC: anyone can post here.
  const limit = await checkRateLimit('calWebhook', clientIp(request.headers));
  if (!limit.allowed) {
    return json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'retry-after': String(Math.max(1, limit.retryAfter)) } },
    );
  }

  // Refuse before buffering when the sender says it is big; check again after, because the
  // header is only a claim.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return fail('payload_too_large', 413);
  }
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return fail('payload_too_large', 413);
  if (
    !verifyCalSignature(rawBody, request.headers.get('x-cal-signature-256'), env.CAL_WEBHOOK_SECRET)
  ) {
    return fail('invalid_signature', 401);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return fail('invalid_body', 400);
  }

  const change = readCalWebhook(body);
  if (!change) return json({ ignored: true });

  const { data: outcome, error } = await serviceClient().rpc('record_booking', {
    p_uid: change.uid,
    p_status: change.status,
    p_session_id: change.sessionId,
    p_starts_at: change.startsAt,
    p_email: change.email,
    p_name: change.name,
    p_rescheduled_from: change.rescheduledFrom,
    ...(!change.sessionId &&
    change.hostEmail &&
    change.email &&
    change.startsAt &&
    change.status === 'confirmed' &&
    !change.rescheduledFrom
      ? { p_host_email: change.hostEmail }
      : {}),
  });

  if (error) {
    // A 500 makes Cal.com retry, which is what we want for a database blip.
    console.error(JSON.stringify({ event: 'booking_record_failed', error: error.message }));
    return fail('internal_error', 500);
  }

  console.log(
    JSON.stringify({
      event: 'booking_webhook',
      outcome,
      status: change.status,
      metadataPresent: change.sessionId !== null,
      linked: await recordedLink(change.uid),
    }),
  );
  return json({ outcome });
}

// A reschedule can inherit the original lead, and an erased lead can still
// appear in metadata. Report only the saved association, never the ID.
// Read failure must not trigger a retry of an already committed delivery.
async function recordedLink(uid: string): Promise<boolean | null> {
  try {
    const { data, error } = await serviceClient()
      .from('bookings')
      .select('session_id')
      .eq('provider', 'cal.com')
      .eq('provider_event_id', uid)
      .abortSignal(AbortSignal.timeout(1200))
      .maybeSingle();
    return error || !data ? null : Boolean(data.session_id);
  } catch {
    return null;
  }
}
