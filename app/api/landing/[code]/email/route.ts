import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { fail, json, readJson } from '@/lib/api';
import { resolveCode } from '@/lib/db/landing';
import { getRep } from '@/lib/db/server';
import { getStaff } from '@/lib/auth/staff';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { emailConfigured, sendEmail } from '@/lib/email/mailer';
import { offerEmail } from '@/lib/email/offer-email';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';
import { noStore, spendContactBucket, queueContactAlert } from '@/lib/landing/contact';
import { pageContact, startCardAlert } from '@/lib/landing/page-contact';
import { OFFER_CONSENT_VERSION, CALLBACK_CONSENT_VERSION } from '@/lib/landing/capture-view';

export const dynamic = 'force-dynamic';
const schema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    consent: z.literal(true),
    consentVersion: z.string(),
  })
  .strict();

// A request for a copy and a request for a reply have different consent. Never
// switch between them silently if configuration changes while the form is open.
export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);
  const body = await readJson(request);
  const address = z.object({ email: schema.shape.email }).safeParse(body);
  if (!address.success) return fail('invalid_email', 400);
  const code = normaliseCode((await context.params).code);
  const ip = clientIp(await headers());
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return fail('not_found', 404);
  };
  if (!isLandingCode(code)) return miss();
  if (!(await checkRateLimit('landingEmail', ip)).allowed) return fail('rate_limited', 429);
  const resolved = await resolveCode(code, null);
  if (resolved.audience === 'unavailable') return fail('email_unavailable', 503);
  if (resolved.audience !== 'prospect' && resolved.audience !== 'owner') return miss();
  const portfolio = resolved.audience === 'owner';
  if (portfolio && resolved.unverified) return miss();
  if (!portfolio && resolved.held) return fail('not_ready', 409);
  const userId = portfolio ? resolved.ownerId : resolved.session.user_id;
  const sessionId = portfolio ? resolved.sessionId : resolved.session.id;
  const [rep, jar] = await Promise.all([getRep(), cookies()]);
  if (
    rep?.userId === userId ||
    jar.get(REP_DEVICE_COOKIE)?.value === userId ||
    (rep && (await getStaff()))
  )
    return fail('owner_preview', 403);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return fail('consent_changed', 409);
  const { email, consentVersion } = parsed.data;
  const copy = consentVersion === OFFER_CONSENT_VERSION;
  const offer = resolved.offer;
  if (!copy && consentVersion !== CALLBACK_CONSENT_VERSION) return fail('consent_changed', 409);
  if (copy && (!emailConfigured() || !offer)) return fail('email_unavailable', 503);
  if (
    !copy &&
    (!resolved.rep.contactForm.enabled ||
      (!portfolio &&
        (resolved.booked ||
          resolved.asked ||
          ['dropped', 'replied'].includes(resolved.session.followup_outcome ?? ''))))
  )
    return fail('not_ready', 409);
  const db = serviceClient();
  if (copy && sessionId) {
    const { count, error } = await db
      .from('session_events')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .eq('type', 'page_emailed')
      .gte('occurred_at', new Date(Date.now() - 86400000).toISOString());
    if (error || count === null) return fail('email_unavailable', 503);
    if (count >= 3) return fail('rate_limited', 429);
  }
  if (copy && !(await checkRateLimit('offerPerCard', code)).allowed)
    return fail('rate_limited', 429);
  const limited = await spendContactBucket(code);
  if (limited) return limited;
  const { data, error } = await pageContact(
    db,
    jar,
    { code, userId, sessionId, screen: Boolean(resolved.screenQr) },
    { contact: email, consentVersion, deferAlert: copy },
  );
  if (error || !data) return fail('unavailable', 503);
  if (data.status === 'gone') return miss();
  if (!['saved', 'separate'].includes(data.status)) return fail('answers_changed', 409);
  if (!copy || !offer) return json({ requested: true }, noStore);
  let sent = false;
  try {
    const result = await sendEmail({
      to: email,
      ...offerEmail(offer, resolved.rep.fullName),
      replyTo: resolved.rep.contactEmail ?? undefined,
      idempotencyKey: `offer:${sessionId ?? code}:${email}:${new Date().toISOString().slice(0, 10)}`,
    });
    sent = result === 'sent';
  } catch {
    // The contact is already saved.
  }
  let recorded = false;
  const attached = sessionId && data.status === 'saved';
  try {
    if (attached) {
      if (!data.consent_at) throw new Error('Missing submission time');
      const { error } = await db.from('session_events').insert({
        session_id: sessionId,
        type: sent ? 'page_emailed' : 'page_email_failed',
        meta: { consent_at: data.consent_at },
      });
      if (error) throw error;
      recorded = true;
    } else {
      const result = await db.rpc('finish_card_copy', {
        p_code: code,
        p_user_id: userId,
        p_id: data.id ?? null,
        p_email: email,
        p_sent: sent,
      });
      if (result.error || !result.data) throw new Error('Copy outcome missing');
      recorded = true;
      startCardAlert();
    }
  } catch {
    console.error('Could not record offer delivery outcome');
  }
  if (attached) await queueContactAlert(sessionId, userId);
  return json(sent ? { sent } : { sent, recorded }, noStore);
}
