import 'server-only';
import { cookies, headers } from 'next/headers';
import { after } from 'next/server';
import { fail } from '@/lib/api';
import { getStaff } from '@/lib/auth/staff';
import { resolveGate, type GateResolved } from '@/lib/db/landing';
import { getRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { CARD_LEAD_CONSENT_VERSION, type CardLead } from '@/lib/domain/card-lead';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { emailConfigured } from '@/lib/email/mailer';
import { kickWorkers } from '@/lib/jobs/kick';
import {
  contactToken,
  contactTokenHash,
  prospectAnswerHash,
  queueContactAlert,
} from '@/lib/landing/contact';
import { setProspectCookie } from '@/lib/landing/cookies';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

export type OwnerResolved = Extract<GateResolved, { audience: 'owner' }>;
type ProspectResolved = Extract<GateResolved, { audience: 'prospect' }>;
type CardLeadTarget = Pick<OwnerResolved, 'code' | 'cardId' | 'ownerId' | 'unverified'>;

/**
 * Who may leave details on a card's portfolio. The body has already been validated, so
 * junk never spends a limiter. The visitor's own bucket (per IP) is spent first; the
 * per-card bucket only after the code is confirmed to show a portfolio, so requests
 * for the wrong code or the wrong kind of card can never lock a booth card.
 * A card with a live page is served too: someone it was forwarded to, or a second device, is
 * not that lead, so /answers sends them here to be saved as a contact of their own. The
 * scanner of a Phone Card can finish its form if the rep completes the brief meanwhile.
 */
export async function cardLeadAccess(
  raw: string,
): Promise<Response | OwnerResolved | ProspectResolved> {
  const code = normaliseCode(raw);
  const ip = clientIp(await headers());
  const miss = async () => {
    await checkRateLimit('landingMiss', ip);
    return fail('not_found', 404);
  };
  if (!isLandingCode(code)) return miss();

  const ipLimit = await checkRateLimit('cardLeadIp', `ip:${ip}`);
  if (!ipLimit.allowed) return fail('rate_limited', 429);

  const [rep, cookieStore] = await Promise.all([getRep(), cookies()]);
  const resolved = await resolveGate(code, rep?.userId ?? null);
  if (resolved.audience === 'unavailable') return fail('unavailable', 503);
  if (resolved.audience === 'rep') return fail('owner_preview', 403);
  if (resolved.audience !== 'owner' && resolved.audience !== 'prospect') return miss();
  const ownerId = resolved.audience === 'owner' ? resolved.ownerId : resolved.session.user_id;
  if (cookieStore.get(REP_DEVICE_COOKIE)?.value === ownerId || (rep && (await getStaff())))
    return fail('owner_preview', 403);
  // The same doors as the live page's own form. A Phone Card visitor may finish what they began.
  if (
    resolved.audience === 'prospect' &&
    !resolved.screenQr &&
    (resolved.held || !resolved.rep.contactForm.enabled)
  )
    return fail('not_ready', 409);
  if (!(await checkRateLimit('cardLeadCard', `card:${code}`)).allowed)
    return fail('rate_limited', 429);
  return resolved;
}

/** Where a shared contact is saved: the card and its owner. Null when the card is gone. */
export async function cardLeadTarget(
  resolved: OwnerResolved | ProspectResolved,
): Promise<CardLeadTarget | null | 'unavailable'> {
  if (resolved.audience === 'owner') return resolved;
  const { data, error } = await serviceClient()
    .from('cards')
    .select('id')
    .eq('code', resolved.code)
    .eq('user_id', resolved.session.user_id)
    .maybeSingle();
  if (error) return 'unavailable';
  // A card with a live page has been checked.
  return data
    ? {
        code: resolved.code,
        cardId: data.id,
        ownerId: resolved.session.user_id,
        unverified: false,
      }
    : null;
}

/**
 * Stores the lead for the card's owner and queues their alert. Touches nothing else:
 * no session, no tap, no card status, so an unchecked sticker is never claimed.
 * Resubmitting the same email is a no-op that still reports success.
 */
export async function saveCardLead(
  resolved: CardLeadTarget,
  lead: CardLead,
): Promise<'saved' | 'removed' | 'unavailable'> {
  const jar = await cookies();
  const existingToken = jar.get('prospect_answers')?.value;
  // A browser that already holds the card's visit token is the same visitor: reuse it, so the
  // lead and the session answer to one proof and are erased together.
  const existingHash =
    contactTokenHash(existingToken) ?? contactTokenHash(jar.get('prospect_visit')?.value);
  const newToken = existingHash ? null : contactToken();
  const notify = emailConfigured();
  const { data: inserted, error } = await serviceClient().rpc('save_card_lead', {
    p_card_id: resolved.cardId,
    p_expected_owner: resolved.ownerId,
    p_name: lead.name,
    p_email: lead.email,
    p_phone: lead.phone,
    p_company: lead.company,
    p_note: lead.note,
    p_card_unverified: resolved.unverified,
    p_consent_version: CARD_LEAD_CONSENT_VERSION,
    p_notify: notify,
    p_visitor_token_hash: newToken ? contactTokenHash(newToken) : existingHash,
  });
  if (error) return error.code === 'P0002' ? 'removed' : 'unavailable';
  if (inserted && newToken) setProspectCookie(jar, 'prospect_answers', newToken, resolved.code);

  if (inserted && !notify) {
    // The lead is saved but no alert job is made, so nothing downstream can log it.
    console.log(
      JSON.stringify({ event: 'email_skipped', kind: 'card_lead_alert', cardId: resolved.cardId }),
    );
  }
  if (inserted && notify) {
    after(async () => {
      try {
        await kickWorkers();
      } catch {
        console.error(JSON.stringify({ event: 'kick_failed', cardId: resolved.cardId }));
      }
    });
  }
  return 'saved';
}

/** Keep the prospect's submission alongside the rep's own notes and contact fields. */
export async function saveScreenDetails(
  code: string,
  sessionId: string,
  ownerId: string,
  lead: CardLead,
): Promise<'saved' | 'changed' | 'unavailable'> {
  const answers = [
    { label: 'Name', value: lead.name },
    ...(lead.company ? [{ label: 'Company', value: lead.company }] : []),
    ...(lead.note ? [{ label: 'Note', value: lead.note }] : []),
  ];
  const { data, error } = await serviceClient()
    .from('sessions')
    .update({
      prospect_answer_token_hash: prospectAnswerHash(code, sessionId, await cookies()),
      prospect_submitted_email: lead.email,
      prospect_submitted_phone: lead.phone,
      prospect_form_answers: answers,
      prospect_consent_at: new Date().toISOString(),
    })
    .eq('id', sessionId)
    .eq('user_id', ownerId)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .is('prospect_consent_at', null)
    .select('id')
    .maybeSingle();
  if (error) return 'unavailable';
  if (!data) return 'changed';
  await queueContactAlert(sessionId, ownerId);
  return 'saved';
}
