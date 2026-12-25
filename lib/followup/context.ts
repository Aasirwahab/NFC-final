import { conversation } from '@/lib/domain/conversation';
import 'server-only';
import { getBusinessProfile, getEvent, getProfile } from '@/lib/db/rep';
import type { Row } from '@/lib/db/types';
import { primaryProblem, publicEventName } from '@/lib/domain/pitch';
import { privateNoteFrom } from '@/lib/enrich/brief';
import { readPlan } from '@/lib/enrich/plan';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { linkedinDoubted } from '@/lib/enrich/person/store';
import { env } from '@/lib/env';
import { ensureLeadPage, leadFollowupOffer } from '@/lib/db/lead-page';
import { firstEmailLinks } from './first-email';
import { draftForChannel, type FollowupInput } from './draft';
import { EMAIL_SUBJECT_MAX, DEFAULT_SUBJECT, type ComposerChannel } from './composer';
import type { PrivateContext } from './refine';

export type DraftInput = Omit<FollowupInput, 'channel'>;

/** The inputs of the app's own draft. The private note is not one of them. */
export async function followupDraftInput(
  userId: string,
  session: Row<'sessions'>,
  prepareEmail = false,
): Promise<DraftInput> {
  const [event, profile, business, offer, page] = await Promise.all([
    getEvent(userId, session.event_id),
    getProfile(userId),
    getBusinessProfile(userId),
    prepareEmail ? leadFollowupOffer(userId, session.id) : null,
    prepareEmail ? ensureLeadPage(userId, session.id) : null,
  ]);
  return {
    prospectName: session.prospect_name,
    repFullName: profile?.full_name?.trim() || 'the team',
    eventName: publicEventName(event?.name),
    intent: conversation(session.custom_problems)?.intent,
    problem: primaryProblem({
      problems: session.problems,
      customProblems: session.custom_problems,
    }),
    businessName: business?.company_name ?? null,
    offer,
    links: prepareEmail
      ? firstEmailLinks(env.NEXT_PUBLIC_APP_URL, page, profile?.booking_url)
      : undefined,
  };
}

/** The app's draft for one composer channel. */
export function aiDraft(
  channel: ComposerChannel,
  input: DraftInput,
): { body: string; subject: string | null } {
  const draft = draftForChannel(channel === 'sms' ? 'text' : channel, input);
  return {
    body: draft?.text ?? '',
    subject:
      channel === 'email' ? (draft?.subject ?? DEFAULT_SUBJECT).slice(0, EMAIL_SUBJECT_MAX) : null,
  };
}

/** Kept on the server, for the local checks only. */
export function privateContext(session: Row<'sessions'>): PrivateContext {
  return {
    privateNote: privateNoteFrom(session.memorable_info),
    neverMention: readPlan(session.research)?.never_mention ?? [],
  };
}

/**
 * The lead's LinkedIn profile to open. The saved link counts: only the rep's own save writes it,
 * after scanning the person's QR, pasting it or picking them. Search suggestions and links from a
 * prospect's request never land there. A finished lookup that shows another name takes it away
 * until the rep says "Yes, that's them". Read fresh at every hand-off, never from the browser.
 */
export async function confirmedLinkedin(
  session: Pick<Row<'sessions'>, 'id' | 'linkedin_url' | 'prospect_name'>,
): Promise<string | null> {
  const saved = linkedinProfileHref(session.linkedin_url);
  return saved && !(await linkedinDoubted(session)) ? saved : null;
}

/**
 * The one point Mention may add. Always null for now: the plan's usable_context is model-written
 * and carries no source, so nothing is approved, provenance-backed evidence yet. With no point the
 * Mention button is hidden and the route refuses 'mention'. Feed this from evidence that has a
 * stored source the rep has seen before showing the button again.
 */
export function approvedPoint(): string | null {
  return null;
}

/** Construct model input only from the explicitly allowed fields, never stored draft text. */
export function modelDraft(channel: ComposerChannel, input: DraftInput): string {
  return aiDraft(channel, {
    prospectName: input.prospectName,
    repFullName: input.repFullName,
    eventName: input.eventName,
    businessName: input.businessName,
    intent: input.intent,
    problem: null,
  }).body;
}
