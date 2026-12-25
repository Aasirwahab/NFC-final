import 'server-only';
import type { cookies } from 'next/headers';
import { z } from 'zod';
import type { CountryCode } from 'libphonenumber-js';
import { fail } from '@/lib/api';
import { hasContact as hasReachableContact } from '@/lib/capture/lead-validation';
import { serviceClient } from '@/lib/db/service';
import type { ContactFormAnswer } from '@/lib/domain/contact-form';
import { FOLLOWUP_CHANNELS, type FollowupChannel } from '@/lib/domain/followup-prefs';
import { channelLabels, normaliseRequestContact } from '@/lib/domain/prospect-requests';
import { normaliseProspectContact } from '@/lib/domain/prospect-answers';
import { PREFERENCE_LABEL } from './capture-view';
import {
  contactToken,
  contactTokenHash,
  prospectAnswerHash,
  queueContactAlert,
  spendContactBucket,
} from './contact';
import { setProspectCookie } from './cookies';

const CONTROL = /[\u0000-\u001f\u007f]/;
const line = z
  .string()
  .trim()
  .max(100)
  .refine((value) => !CONTROL.test(value));

export const captureSchema = z
  .object({ contact: z.string().trim().min(1).max(254), consent: z.literal(true) })
  .strict();

export const captureMoreSchema = z
  .object({
    name: line.optional(),
    company: line.optional(),
    prefers: z.enum(FOLLOWUP_CHANNELS).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.name || value.company || value.prefers));

/**
 * An email, or a phone number. A national number is completed with the visitor's own country
 * when their browser says it ("050 123 4567" in the UAE), so WhatsApp can use it; otherwise it
 * is kept as typed, by the same rule as every other form.
 */
export function captureContact(value: string, country?: CountryCode) {
  const contact = normaliseProspectContact(value);
  if (!contact?.phone) return contact;
  return { email: null, phone: normaliseRequestContact('text', value, country) ?? contact.phone };
}

/** The optional extras as answers. The database merges them with what is already saved. */
export function captureAnswers(more: {
  name?: string;
  company?: string;
  prefers?: FollowupChannel;
}): ContactFormAnswer[] {
  return [
    { label: 'Name', value: more.name },
    { label: 'Company', value: more.company },
    { label: PREFERENCE_LABEL, value: more.prefers && channelLabels[more.prefers] },
  ].filter((answer): answer is ContactFormAnswer => Boolean(answer.value));
}

/** What the database answered, as the page's response. Null means it was saved. */
export function captureRefusal(outcome: string): Response | null {
  switch (outcome) {
    case 'saved':
      return null;
    case 'gone':
      return fail('not_found', 404);
    case 'details_needed':
    case 'answers_changed':
      return fail(outcome, 409);
    case 'answers_too_long':
    case 'channel_not_offered':
      return fail(outcome, 400);
    default:
      return fail('unavailable', 503);
  }
}

/**
 * Puts a visitor's contact on a lead, for every form that does so. Whose lead it is, the merge
 * with earlier answers and the record of what they agreed to are one database transaction
 * (save_prospect_contact); this adds the quota, the browser's proof cookie and the rep's alert.
 * Returns the refusal, or null once it is saved.
 */
export async function saveProspectContact(
  access: {
    code: string;
    cookieStore: Awaited<ReturnType<typeof cookies>>;
    db: ReturnType<typeof serviceClient>;
    screenQr: boolean;
    sessionId: string;
    ownerId: string;
  },
  details: {
    contact: { email: string | null; phone: string | null };
    answers: ContactFormAnswer[];
    consentVersion: string;
    source: 'portfolio' | 'prospect_page' | 'details_form';
    /** The version of the lead the visitor was looking at, when the form depends on it. */
    detailsRevision?: number;
  },
): Promise<Response | null> {
  const { code, cookieStore, db, screenQr, sessionId, ownerId } = access;
  const held = prospectAnswerHash(code, screenQr ? sessionId : undefined, cookieStore);
  const proof = {
    p_session_id: sessionId,
    p_user_id: ownerId,
    p_visit_token_hash: contactTokenHash(cookieStore.get('prospect_visit')?.value),
    p_request_token_hash: contactTokenHash(cookieStore.get('prospect_requests')?.value),
    p_screen: screenQr,
  };
  // Asked first, so someone with a forwarded link cannot use up the real visitor's quota. The
  // save asks again under the lock.
  const claim = await db.rpc('prospect_contact_claim', { ...proof, p_answer_token_hash: held });
  if (claim.error || !claim.data) return fail('unavailable', 503);
  if (claim.data !== 'owner' && claim.data !== 'open') return captureRefusal(claim.data);

  // Charged only now: a post that fails validation never spends the card's quota.
  const limited = await spendContactBucket(code);
  if (limited) return limited;

  // A portfolio share may have already set this proof cookie. Keep its hash
  // so full removal can find the visitor's earlier shares.
  const token = held || screenQr ? null : contactToken();
  const saved = await db.rpc('save_prospect_contact', {
    ...proof,
    p_answer_token_hash: token ? contactTokenHash(token) : held,
    p_email: details.contact.email,
    p_phone: details.contact.phone,
    p_answers: details.answers,
    p_consent_version: details.consentVersion,
    p_source: details.source,
    p_details_revision: details.detailsRevision ?? null,
  });
  if (saved.error || !saved.data) return fail('unavailable', 503);
  const refusal = captureRefusal(saved.data);
  if (refusal) return refusal;
  if (token) setProspectCookie(cookieStore, 'prospect_answers', token, code);
  await queueContactAlert(sessionId, ownerId);
  return null;
}

/**
 * Whether the rep can already reach this person, so the page never asks twice. Only a yes or no
 * leaves this function: the page may be a forwarded link, so it must never hold the contact.
 * A failed read answers "no": asking again is harmless, a page that never asks is not.
 */
export async function hasContact(sessionId: string): Promise<boolean> {
  try {
    const db = serviceClient();
    const [session, shared] = await Promise.all([
      db
        .from('sessions')
        .select(
          'prospect_email, prospect_phone, prospect_submitted_email, prospect_submitted_phone, prospect_consent_at, linkedin_url',
        )
        .eq('id', sessionId)
        .maybeSingle(),
      db.from('card_leads').select('id').eq('session_id', sessionId).limit(1),
    ]);
    const s = session.data;
    return Boolean(
      s?.prospect_consent_at ||
      (s &&
        hasReachableContact({
          phone: s.prospect_phone ?? '',
          email: s.prospect_email ?? '',
          linkedin: s.linkedin_url ?? '',
          submittedEmail: s.prospect_submitted_email,
          submittedPhone: s.prospect_submitted_phone,
        })) ||
      shared.data?.length,
    );
  } catch {
    console.error(JSON.stringify({ event: 'has_contact_failed', sessionId }));
    return false;
  }
}
