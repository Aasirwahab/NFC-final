import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { after } from 'next/server';
import { fail } from '@/lib/api';
import { alert } from '@/lib/alert';
import { screenCookieName } from '@/lib/cards/screen-access';
import { getStaff } from '@/lib/auth/staff';
import { resolveGate } from '@/lib/db/landing';
import { getRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { emailConfigured } from '@/lib/email/mailer';
import { kickWorkers } from '@/lib/jobs/kick';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

export const noStore = { headers: { 'cache-control': 'no-store' } };

export function contactToken() {
  return randomBytes(32).toString('hex');
}

export function contactTokenHash(token: string | undefined) {
  return token && /^[a-f0-9]{64}$/.test(token)
    ? createHash('sha256').update(token).digest('hex')
    : null;
}

export function prospectAnswerHash(
  code: string,
  screenSessionId: string | undefined,
  cookieStore: Awaited<ReturnType<typeof cookies>>,
) {
  return contactTokenHash(
    cookieStore.get(screenSessionId ? screenCookieName(code, screenSessionId) : 'prospect_answers')
      ?.value,
  );
}

/**
 * The checks every card-scoped prospect route shares: a valid code, the limiters, the
 * signed-in identity, and the card resolved for that identity. The caller decides which
 * audiences it serves.
 */
async function cardGate(raw: string) {
  const code = normaliseCode(raw);
  const ip = clientIp(await headers());
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return fail('not_found', 404);
  };
  if (!isLandingCode(code)) return miss();

  const [ipLimit, cardLimit] = await Promise.all([
    checkRateLimit('prospectAnswers', `ip:${ip}:card:${code}`),
    checkRateLimit('prospectAnswers', `card:${code}`),
  ]);
  if (!ipLimit.allowed || !cardLimit.allowed) return fail('rate_limited', 429);

  const [rep, cookieStore] = await Promise.all([getRep(), cookies()]);
  const resolved = await resolveGate(code, rep?.userId ?? null);
  if (resolved.audience === 'unavailable') return fail('unavailable', 503);
  if (resolved.audience === 'rep') return fail('owner_preview', 403);
  return { code, rep, cookieStore, resolved, miss };
}

/**
 * Spends the card's submission quota. Call it only once the body has passed the
 * content-type and schema checks and the card is confirmed an unheld prospect page
 * (prospectContactAccess): junk or invalid posts must never exhaust a card's quota and
 * lock out the real prospect. Returns the 429 response, or null when allowed.
 */
export async function spendContactBucket(code: string): Promise<Response | null> {
  return (await checkRateLimit('prospectContact', `card:${code}`)).allowed
    ? null
    : fail('rate_limited', 429);
}

export async function prospectContactAccess(raw: string) {
  const gate = await cardGate(raw);
  if (gate instanceof Response) return gate;
  const { rep, cookieStore, resolved, miss } = gate;
  if (resolved.audience !== 'prospect') return miss();
  if (
    cookieStore.get(REP_DEVICE_COOKIE)?.value === resolved.session.user_id ||
    (rep && (await getStaff()))
  )
    return fail('owner_preview', 403);
  if (resolved.held) return fail('not_ready', 409);
  return { resolved, cookieStore, db: serviceClient() };
}

/**
 * Access for the one-field capture. It serves the brief, as the other contact routes do, and
 * also the rep's portfolio while a live lead has no details yet, so the contact lands on that
 * lead. With no live lead there is nothing to attach it to: `target` is null and the page asks
 * for the fuller form, which the owner receives as a shared contact.
 */
export async function prospectCaptureAccess(raw: string) {
  const gate = await cardGate(raw);
  if (gate instanceof Response) return gate;
  const { code, rep, cookieStore, resolved, miss } = gate;
  if (resolved.audience !== 'prospect' && resolved.audience !== 'owner') return miss();
  const portfolio = resolved.audience === 'owner';
  const ownerId = portfolio ? resolved.ownerId : resolved.session.user_id;
  if (cookieStore.get(REP_DEVICE_COOKIE)?.value === ownerId || (rep && (await getStaff())))
    return fail('owner_preview', 403);
  if (!portfolio && (resolved.held || !resolved.rep.contactForm.enabled))
    return fail('not_ready', 409);
  const sessionId = portfolio ? resolved.sessionId : resolved.session.id;
  return {
    code,
    cookieStore,
    db: serviceClient(),
    rep: resolved.rep,
    screenQr: Boolean(resolved.screenQr),
    target: sessionId ? { sessionId, ownerId, portfolio } : null,
  };
}

/**
 * Access for the first-visit route. Unlike the form routes it does not wait for the
 * pitch: a physical card whose session is registered can be removed whether its page is
 * the finished brief, the holding page (held for review) or the portfolio (no details
 * yet), so all three get a token. A Phone Card has its own screen cookie instead.
 * `rep` is the signed-in identity, if any: the route never issues a token to one.
 */
export async function prospectVisitAccess(raw: string) {
  const gate = await cardGate(raw);
  if (gate instanceof Response) return gate;
  const { code, rep, cookieStore, resolved, miss } = gate;
  const target =
    resolved.audience === 'prospect'
      ? {
          sessionId: resolved.session.id,
          ownerId: resolved.session.user_id,
          screenQr: Boolean(resolved.screenQr),
        }
      : resolved.audience === 'owner' && resolved.sessionId
        ? {
            sessionId: resolved.sessionId,
            ownerId: resolved.ownerId,
            screenQr: Boolean(resolved.screenQr),
          }
        : null;
  if (!target) return miss();
  if (cookieStore.get(REP_DEVICE_COOKIE)?.value === target.ownerId || (rep && (await getStaff())))
    return fail('owner_preview', 403);
  return {
    code,
    rep,
    cookieStore,
    db: serviceClient(),
    sessionId: target.sessionId,
    screenQr: target.screenQr,
    leadPage: resolved.audience === 'prospect' && Boolean(resolved.leadPage),
  };
}

export async function queueContactAlert(sessionId: string, userId: string) {
  if (!emailConfigured()) {
    // No job is made, so nothing downstream can log it: say so here.
    console.log(JSON.stringify({ event: 'email_skipped', kind: 'contact_alert', sessionId }));
    return;
  }
  const { error } = await serviceClient().from('jobs').insert({
    type: 'notify_contact',
    session_id: sessionId,
    user_id: userId,
  });
  // A live job picks this submission up: it re-reads after sending, so one that loaded
  // before this save still sends it (lib/notify/contact.ts).
  if (error && !(error.code === '23505' && error.message.includes('jobs_one_live_per_session'))) {
    alert('contact_alert_enqueue_failed', { sessionId, code: error.code });
    return;
  }
  after(async () => {
    try {
      await kickWorkers();
    } catch {
      console.error(JSON.stringify({ event: 'kick_failed', sessionId }));
    }
  });
}
