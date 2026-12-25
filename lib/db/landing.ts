import 'server-only';
import { leadFollowupOffer } from './lead-page';
import { chooseOffer, type Offer } from '@/lib/landing/offer';
import { LEAD_IDENTITY_COLUMNS, withLeadIdentity } from '@/lib/domain/lead-label';
import { boundedServices } from '@/lib/domain/services';
import { parseContactForm, type ContactForm } from '@/lib/domain/contact-form';
import { decideAudience } from '@/lib/domain/audience';
import {
  offeredChannels,
  parseFollowupPrefs,
  type FollowupPrefs,
} from '@/lib/domain/followup-prefs';
import {
  isHeld,
  isUnverifiedSticker,
  cardServesPage,
  pageAvailability,
  viewForSession,
  type ProspectView,
} from '@/lib/domain/render-state';
import type { ContactCard } from '@/lib/domain/vcard';
import { hasConversation, publicEventName, templatePitch } from '@/lib/domain/pitch';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { linkedinHref } from '@/lib/domain/linkedin';
import { mayOpenCard } from '@/lib/cards/screen-access';
import { parseBookingUrl } from '@/lib/booking/link';
import { DbReadError, readMany, readOne } from '@/lib/db/read';
import { loadShowcase, type Showcase } from './showcase';
import { serviceClient } from './service';
import type { Row } from './types';

/**
 * Resolving `/c/[code]` (spec §8, §16).
 *
 * One URL is tapped by two different people for two different reasons — the rep,
 * before handing the card over, and the prospect, hours later — so one route
 * serves both audiences and this module decides which.
 *
 *   card not found ................. generic 404 (never "no such code")
 *   signed in AND owns this card ... REP VIEW (never counts as a tap)
 *   everyone else .................. PROSPECT VIEW
 *
 * Every read here uses the service role, server-side. No browser reaches the
 * sessions table, which is what keeps prospect names and personal notes off the
 * public internet (§9.2).
 */

/**
 * The prospect-facing projection. `memorable_info` is NOT in it, and is not
 * selected from the database at all.
 *
 * "Arsenal fan, two kids" exists only because a human was in the room — it is the
 * real moat (§5) and the sharp edge (§23.1). It shapes the pitch's tone during
 * enrichment; it is never printed on the page and never repeated by the chatbot.
 * Leaving it out of the query is the cheapest way to guarantee that: a template
 * cannot render a field the server never loaded.
 */
const PROSPECT_SESSION_COLUMNS = [
  'id',
  'user_id',
  'event_id',
  'details_completed_at',
  'prospect_name',
  'prospect_company',
  'problems',
  'custom_problems',
  'enrichment_status',
  'generated_pitch',
  'rep_pitch',
  'details_revision',
  'pitch_approved_revision',
  'first_viewed_at',
  'chat_response_count',
  'registered_at',
  'followup_outcome',
  'erasure_requested_at',
].join(', ');

export type ProspectSession = Pick<
  Row<'sessions'>,
  | 'id'
  | 'user_id'
  | 'event_id'
  | 'details_completed_at'
  | 'prospect_name'
  | 'prospect_company'
  | 'problems'
  | 'custom_problems'
  | 'enrichment_status'
  | 'generated_pitch'
  | 'rep_pitch'
  | 'details_revision'
  | 'pitch_approved_revision'
  | 'first_viewed_at'
  | 'chat_response_count'
  | 'registered_at'
  | 'followup_outcome'
>;

/** What the rep view needs: enough to say "Card 3 — Blue, Tom at BuildRite". */
const REP_SESSION_COLUMNS =
  'id, event_sequence_number, colour_tag, prospect_name, prospect_company, ' +
  `registered_at, details_completed_at, enrichment_status, first_viewed_at, ${LEAD_IDENTITY_COLUMNS}`;

export type RepSession = Pick<
  Row<'sessions'>,
  | 'id'
  | 'event_sequence_number'
  | 'colour_tag'
  | 'prospect_name'
  | 'prospect_company'
  | 'registered_at'
  | 'details_completed_at'
  | 'enrichment_status'
  | 'first_viewed_at'
>;

export type RepProfile = {
  fullName: string;
  title: string | null;
  photoUrl: string | null;
  /** The rep's Cal.com event (§19.1). Null: no booking embed, and no dead button. */
  bookingUrl: string | null;
  /** The rep's own LinkedIn profile, from Setup. */
  linkedinUrl: string | null;
  /** Direct contact, shown only when set and valid (see lib/landing/contact-links). */
  /**
   * The rep's number, split by what it may be used for: a Call link only while Phone is on,
   * a direct WhatsApp link only while WhatsApp is one of their channels. Null when neither
   * applies, so the number is then nowhere on the page.
   */
  callPhone: string | null;
  whatsappPhone: string | null;
  contactEmail: string | null;
  /** IANA zone the rep works in; used to show "we met at HH:MM". */
  timezone: string;
  /** The rep reviews each pitch before a prospect sees it (Setup). */
  reviewBeforeLive: boolean;
  contactForm: ContactForm;
  /** How this rep follows up: the channels a prospect may ask for, and whether Phone is off. */
  followupPrefs: FollowupPrefs;
};

export type BusinessProfile = {
  companyName: string;
  tagline: string | null;
  logoUrl: string | null;
  services: string[];
  website: string | null;
};

export type Resolved =
  | { audience: 'removed' }
  /** `otherBrowser`: a live Phone Card session whose binding cookie this browser lacks. */
  | { audience: 'missing'; otherBrowser?: true; expired?: { repFirstName: string } }
  /**
   * The database could not be reached. Distinct from 'missing' on purpose: a
   * genuine miss tells the visitor the card is not active, and saying that
   * during an outage tells someone holding a perfectly good card to throw it
   * away. §16's rule is "never show a raw error", not "never tell the truth".
   *
   * This does not weaken the enumeration guarantee in §22.2. It is reachable
   * only by an infrastructure failure, never by guessing a code, so a real miss
   * and a known-card-with-no-session remain byte-identical.
   */
  | { audience: 'unavailable' }
  /**
   * "One card, two jobs" (2026-09-25 review): a real card with no live prospect
   * (not yet registered, released, or voided after a mix-up) is the rep's own
   * business card. Only the rep's public face, never session data. Unknown codes
   * are still the generic 404.
   */
  | {
      audience: 'owner';
      code: string;
      /** The card's owner, so a first tap can be filed under their account. */
      ownerId: string;
      cardId: string;
      /**
       * Written but not yet checked (T-028). The portfolio shows, but nothing is
       * recorded and nothing is claimed: no tap, no session, no chat. Details a
       * visitor shares are stored as a lead for the owner, marked unverified.
       */
      unverified: boolean;
      screenQr?: true;
      cardStatus: Row<'cards'>['status'];
      /** A live session with no details yet: the tap counts, the page stays the portfolio. */
      sessionId: string | null;
      /** Where and when the rep met this prospect, when a live session names it. */
      met?: { eventName: string | null; registeredAt: string | null } | null;
      rep: RepProfile;
      business: BusinessProfile | null;
      /** The rep's optional showcase; empty means the section stays hidden. */
      showcase: Showcase;
      offer?: Offer | null;
    }
  | {
      audience: 'rep';
      code: string;
      leadPage?: true;
      cardStatus: Row<'cards'>['status'];
      session: RepSession | null;
    }
  | {
      audience: 'prospect';
      code: string;
      session: ProspectSession;
      screenQr?: true;
      leadPage?: true;
      view: ProspectView;
      /** Held for the rep's review: nothing of the pitch may leave (page, email). */
      held: boolean;
      rep: RepProfile;
      business: BusinessProfile | null;
      showcase: Showcase;
      offer?: Offer | null;
      eventName: string | null;
      /** events.event_date (YYYY-MM-DD), when the rep set one. */
      eventDate: string | null;
      /** The rep's own playbook entry for the problem raised, if they wrote one. */
      playbook: Playbook | null;
      /** A follow-up request would be accepted now (not booked, closed or expired). */
      repliesOpen: boolean;
      /** A confirmed or rescheduled booking exists: the page says so instead of asking for a call. */
      booked: boolean;
      /** The calendar was opened from this page before. */
      bookingOpened: boolean;
      /** A "message me" ask is waiting for the rep. */
      asked: boolean;
    };

export type Playbook = { why: string | null; checks: string[]; resourceUrl: string | null };

export type { ProspectView };

/**
 * @param code    the normalised 8-character code from the URL
 * @param repId   the signed-in rep's user id, or null for an anonymous visitor
 */
export async function resolveCode(code: string, repId: string | null): Promise<Resolved> {
  try {
    return await lookupCode(code, repId);
  } catch (error) {
    // A read that failed is not a card that is missing: show the page's normal
    // temporary-error state rather than "not found", and let the visitor retry.
    if (!(error instanceof DbReadError)) throw error;
    console.error(JSON.stringify({ event: 'resolve_code_unavailable', error: error.message }));
    return { audience: 'unavailable' };
  }
}

/**
 * The gate for card-scoped API routes (answers, visit, share). It runs the same checks as
 * `resolveCode` (one code path, so erasure, removal, held and audience rules cannot drift)
 * but reads only the card, the session and the rep's profile. The page-only fields
 * (business, showcase, event, playbook, bookings, `met`) come back empty: do not render from it.
 */
export type GateResolved =
  | Exclude<Resolved, { audience: 'owner' | 'prospect' }>
  | Omit<Extract<Resolved, { audience: 'owner' }>, 'met' | 'business' | 'showcase'>
  | Omit<
      Extract<Resolved, { audience: 'prospect' }>,
      | 'view'
      | 'business'
      | 'showcase'
      | 'eventName'
      | 'eventDate'
      | 'playbook'
      | 'repliesOpen'
      | 'booked'
    >;

export async function resolveGate(code: string, repId: string | null): Promise<GateResolved> {
  try {
    return await lookupCode(code, repId, true);
  } catch (error) {
    if (!(error instanceof DbReadError)) throw error;
    console.error(JSON.stringify({ event: 'resolve_code_unavailable', error: error.message }));
    return { audience: 'unavailable' };
  }
}

async function lookupCode(code: string, repId: string | null, lite = false): Promise<Resolved> {
  const db = serviceClient();
  const repFaceOf = (userId: string) => (lite ? repFaceLite(userId) : repFace(userId));

  const { data: card, error: cardError } = await db
    .from('cards')
    .select(
      'id, user_id, status, written_at, verified_at, screen_issued_at, prospect_details_removed, lead_page, lead_page_session_id',
    )
    .eq('code', code)
    .maybeSingle();

  if (cardError) {
    // A query failure is not a missing card. Telling the difference is the
    // whole point of this branch.
    console.error(JSON.stringify({ event: 'resolve_code_unavailable', error: cardError.message }));
    return { audience: 'unavailable' };
  }

  // Only the card's owner learns from the code that the details were removed. Everyone else
  // gets the ordinary not-found, so a stranger holding the code cannot tell a removal from a
  // dead card or watch for a restore. The prospect's own confirmation is shown by the page
  // that sent the removal (remove-details.tsx), because the landing cookies that prove it is
  // theirs are scoped to /api/landing/<code> and never reach this page.
  if (card?.prospect_details_removed) {
    return decideAudience(card, repId) === 'rep'
      ? { audience: 'removed' }
      : { audience: 'missing' };
  }

  // A sticker that has been written but not yet checked is still on the desk.
  // Whoever taps it sees the owner's portfolio (T-028), but must not claim the card
  // or file a tap: no session, no view, nothing recorded. Chat, status and click
  // counts stay off (see pageGate). The signed-in owner of an unchecked sticker keeps
  // the neutral page, as before.
  if (card && !card.screen_issued_at && isUnverifiedSticker(card)) {
    if (decideAudience(card, repId) === 'rep') return { audience: 'unavailable' };
    const face = await repFaceOf(card.user_id);
    return face
      ? {
          audience: 'owner',
          code,
          ownerId: card.user_id,
          cardId: card.id,
          unverified: true,
          cardStatus: card.status,
          sessionId: null,
          met: null,
          ...face,
        }
      : { audience: 'unavailable' };
  }

  // The audience is decided before the session is read, so each audience costs
  // exactly one query and the prospect's query never names memorable_info.
  //
  // A card is bound to exactly one session for its entire existence (§10.1), so
  // both reads below are a lookup rather than "the most recent session for this
  // card" — the query that used to show one prospect another prospect's details.
  const audience = decideAudience(card, repId);

  // `decideAudience` returns 'missing' exactly when there is no card, but the
  // compiler cannot see that through the function boundary — and an explicit
  // check here is cheaper than a non-null assertion that could outlive the rule.
  if (audience === 'missing' || !card) return { audience: 'missing' };

  // ------------------------------------------------------------- the rep
  if (audience === 'rep') {
    const repSession = readOne(
      'rep session read',
      await db
        .from('sessions')
        .select(REP_SESSION_COLUMNS)
        .eq(card.lead_page_session_id ? 'id' : 'card_id', card.lead_page_session_id ?? card.id)
        .eq('status', 'active')
        .maybeSingle<
          RepSession & {
            prospect_form_answers: unknown;
            card_leads: { name: string | null; company: string | null; created_at: string }[];
          }
        >(),
    );

    if (card.lead_page && !repSession) return { audience: 'missing' };
    if (card.screen_issued_at && !repSession) return { audience: 'missing' };
    return {
      audience: 'rep',
      code,
      ...(card.lead_page_session_id ? { leadPage: true as const } : {}),
      cardStatus: card.status,
      session: repSession ? withLeadIdentity(repSession) : null,
    };
  }

  // -------------------------------------------------------- the prospect
  const session = readOne(
    'prospect session read',
    await db
      .from('sessions')
      .select(PROSPECT_SESSION_COLUMNS)
      .eq(card.lead_page_session_id ? 'id' : 'card_id', card.lead_page_session_id ?? card.id)
      .eq('status', 'active')
      .maybeSingle<ProspectSession & Pick<Row<'sessions'>, 'erasure_requested_at'>>(),
  );

  if (
    session?.erasure_requested_at ||
    (card.lead_page && (!session || session.user_id !== card.user_id || card.status === 'voided'))
  )
    return { audience: 'missing' };
  if (!(await mayOpenCard(card, code, session))) {
    if (session) return { audience: 'missing', otherBrowser: true };
    // A Phone Card QR lasts five minutes and is then retired with no session. The
    // code only ever lives on the rep's own screen, so saying it expired, and whose
    // it was, costs nothing and spares the prospect a dead-looking page.
    if (card.screen_issued_at && card.status !== 'voided') {
      const face = await repFaceOf(card.user_id);
      if (face) {
        const first = face.rep.fullName.trim().split(/\s+/)[0] || face.rep.fullName;
        return { audience: 'missing', expired: { repFirstName: first } };
      }
    }
    return { audience: 'missing' };
  }

  // A known card with no live session is the rep's own business card (2026-09-25
  // review). This deliberately relaxes §22.2's "byte-identical to an unknown
  // code": a valid code now looks different from an invalid one. What it shows
  // is only the rep's public profile, and guessing a valid code in a 31^8 space
  // under the miss limiter is not practical. See docs/handoff for the trade-off.
  //
  // Operating model v2 (2026-09-29): a live session with no details yet is the
  // same page. There is no research to show, so the prospect gets the portfolio,
  // and the tap still counts (`sessionId`).
  if (
    !session ||
    (!card.lead_page && (!session.details_completed_at || !hasConversation(session)))
  ) {
    const [face, met, entries] = await Promise.all([
      repFaceOf(card.user_id),
      session && !lite ? metAt(session) : null,
      lite ? [] : entriesFor(card.user_id),
    ]);
    return face
      ? {
          audience: 'owner',
          code,
          ownerId: card.user_id,
          cardId: card.id,
          unverified: false,
          ...(card.screen_issued_at ? { screenQr: true as const } : {}),
          cardStatus: card.status,
          sessionId: session?.id ?? null,
          met,
          offer: chooseOffer(entries, session?.problems ?? [], session?.custom_problems ?? null),
          ...face,
        }
      : // A real card whose owner has no profile yet. Not a miss: a prospect must not
        // see a dead link or burn their miss budget because the rep skipped Setup.
        { audience: 'unavailable' };
  }

  const resolved = await prospectView(code, session, false, lite, Boolean(card.lead_page));
  if (card.screen_issued_at && resolved.audience === 'prospect') resolved.screenQr = true;
  return resolved;
}

/**
 * Whether the prospect page would show this card's FULL page right now, for the
 * routes that hang off the page (chat, clicks, status, removal). It applies the
 * same predicates `resolveCode` does, so they cannot drift:
 *
 *   missing ...... no card (a plain miss for the caller)
 *   unverified ... written but not checked: the owner's portfolio
 *   no_session ... a card with no live prospect: the rep's portfolio
 *   no_details ... a live session with no details yet: the portfolio
 *   unavailable .. a failed read, or the rep has no profile: never a miss
 *   held ......... holding page while the rep reviews
 *   ready ........ the brief itself
 */
export type PageGate =
  | { kind: 'missing' | 'unverified' | 'no_session' | 'unavailable' }
  | { kind: 'no_details'; session: ProspectSession; screenQr: boolean }
  | { kind: 'held' | 'ready'; session: ProspectSession };

export async function pageGate(code: string, requireBooking = false): Promise<PageGate> {
  try {
    return await readGate(code, requireBooking);
  } catch (error) {
    // A failed read is never a miss and never "ready": callers must not charge the
    // miss limiter, fall back to a default, or act on a half-read page.
    if (!(error instanceof DbReadError)) throw error;
    console.error(JSON.stringify({ event: 'page_gate_unavailable', error: error.message }));
    return { kind: 'unavailable' };
  }
}

async function readGate(code: string, requireBooking: boolean): Promise<PageGate> {
  const db = serviceClient();

  const card = readOne(
    'gate card read',
    await db
      .from('cards')
      .select(
        'id, user_id, status, written_at, verified_at, screen_issued_at, prospect_details_removed, lead_page, lead_page_session_id',
      )
      .eq('code', code)
      .maybeSingle(),
  );
  if (!card || card.prospect_details_removed) return { kind: 'missing' };
  if (!cardServesPage(card)) return { kind: 'unverified' };

  const session = readOne(
    'gate session read',
    await db
      .from('sessions')
      .select(PROSPECT_SESSION_COLUMNS)
      .eq(card.lead_page_session_id ? 'id' : 'card_id', card.lead_page_session_id ?? card.id)
      .eq('status', 'active')
      .maybeSingle<ProspectSession & Pick<Row<'sessions'>, 'erasure_requested_at'>>(),
  );
  if (session?.erasure_requested_at || !(await mayOpenCard(card, code, session)))
    return { kind: 'missing' };
  if (card.lead_page && (!session || session.user_id !== card.user_id || card.status === 'voided'))
    return { kind: 'missing' };
  if (!session) return { kind: 'no_session' };
  const genericLeadPage = card.lead_page && !hasConversation(session);
  const noDetails = !genericLeadPage && pageAvailability(session, false) === 'no_details';
  if (noDetails) return { kind: 'no_details', session, screenQr: Boolean(card.screen_issued_at) };

  const profile = readOne(
    'gate profile read',
    await db
      .from('profiles')
      .select(requireBooking ? 'review_before_live, booking_url' : 'review_before_live')
      .eq('id', session.user_id)
      .maybeSingle<
        Pick<Row<'profiles'>, 'review_before_live'> & Partial<Pick<Row<'profiles'>, 'booking_url'>>
      >(),
  );
  if (!profile) return { kind: 'unavailable' };
  if (requireBooking && !parseBookingUrl(profile.booking_url)) {
    return { kind: 'unavailable' };
  }

  return !genericLeadPage && pageAvailability(session, profile.review_before_live) === 'held'
    ? { kind: 'held', session }
    : { kind: 'ready', session };
}

export type ProspectResolved = Extract<Resolved, { audience: 'prospect' }>;

const REPLY_CLOSING_BOOKING_STATUSES = ['confirmed', 'rescheduled'];

/**
 * Everything around the session that the prospect page shows. Shared by the real
 * tap and the rep's preview (§14.5), so the preview cannot drift from the page.
 */
async function prospectView(
  code: string,
  session: ProspectSession,
  /** The rep's own preview always shows the pitch, so they can approve it. */
  forRep = false,
  lite = false,
  leadPage = false,
): Promise<ProspectResolved | { audience: 'unavailable' }> {
  const db = serviceClient();

  if (lite) {
    const face = await repFaceLite(session.user_id);
    if (!face) return { audience: 'unavailable' };
    const held =
      !forRep &&
      (!leadPage || hasConversation(session)) &&
      isHeld(face.rep.reviewBeforeLive, session);
    return {
      audience: 'prospect',
      code,
      session,
      ...(leadPage ? { leadPage: true as const } : {}),
      held,
      view: viewForSession(session, held),
      ...face,
      eventName: null,
      eventDate: null,
      playbook: null,
      repliesOpen: false,
      booked: false,
      bookingOpened: false,
      asked: false,
    };
  }

  const [face, eventRes, entries, bookedRes, openedRes, askedRes, leadOffer] = await Promise.all([
    repFace(session.user_id),
    db.from('events').select('name, event_date').eq('id', session.event_id).maybeSingle(),
    entriesFor(session.user_id),
    db
      .from('bookings')
      .select('status')
      .eq('session_id', session.id)
      .in('status', REPLY_CLOSING_BOOKING_STATUSES)
      .limit(1),
    // These two only choose a line of copy: a failed read means the plain page.
    db
      .from('session_events')
      .select('id')
      .eq('session_id', session.id)
      .eq('type', 'booking_opened')
      .limit(1),
    db
      .from('prospect_requests')
      .select('id')
      .eq('session_id', session.id)
      .eq('status', 'open')
      .limit(1),
    leadPage ? leadFollowupOffer(session.user_id, session.id) : null,
  ]);

  const event = readOne('prospect event read', eventRes);

  // Without a profile there is no rep name to sign the page with. Rather than
  // render something broken, treat it as a miss.
  if (!face) return { audience: 'unavailable' };

  const held =
    !forRep &&
    (!leadPage || hasConversation(session)) &&
    isHeld(face.rep.reviewBeforeLive, session);

  return {
    audience: 'prospect',
    code,
    session,
    ...(leadPage ? { leadPage: true as const } : {}),
    held,
    view: viewForSession(session, held),
    ...face,
    eventName: publicEventName(event?.name),
    eventDate: event?.event_date ?? null,
    playbook: playbookFor(entries, session.problems ?? []),
    offer: held
      ? null
      : leadPage
        ? leadOffer
        : chooseOffer(entries, session.problems ?? [], session.custom_problems),
    repliesOpen: repliesOpen(session, bookedRes, Date.now(), leadPage),
    booked: (bookedRes.data ?? []).some((b) => REPLY_CLOSING_BOOKING_STATUSES.includes(b.status)),
    bookingOpened: Boolean(openedRes.data?.length),
    // A failed read counts as asked: unsure what they did, the page nudges nobody.
    asked: Boolean(bookedRes.error || openedRes.error || askedRes.error || askedRes.data?.length),
  };
}

/**
 * Mirrors replace_prospect_request's gates, so "Reply to" is never a dead button.
 * Any read error closes replies: Save contact is always safe.
 */
export function repliesOpen(
  session: Pick<ProspectSession, 'details_completed_at' | 'first_viewed_at' | 'followup_outcome'>,
  booked: { data?: { status: string }[] | null; error?: unknown },
  now = Date.now(),
  leadPage = false,
): boolean {
  if (booked.error) return false;
  if (['dropped', 'replied'].includes(session.followup_outcome ?? '')) return false;
  if ((booked.data ?? []).some((b) => REPLY_CLOSING_BOOKING_STATUSES.includes(b.status)))
    return false;
  if (session.details_completed_at || leadPage) return true;
  // The first real tap is recorded after render, so its reply action can already show.
  const firstView = session.first_viewed_at ? Date.parse(session.first_viewed_at) : null;
  return firstView === null || now - firstView < 24 * 60 * 60 * 1000;
}

/** The event and time a live session was registered at, for the portfolio's caption. */
async function metAt(
  session: Pick<ProspectSession, 'event_id' | 'registered_at'>,
): Promise<{ eventName: string | null; registeredAt: string | null }> {
  const event = readOne(
    'portfolio event read',
    await serviceClient().from('events').select('name').eq('id', session.event_id).maybeSingle(),
  );
  return { eventName: publicEventName(event?.name), registeredAt: session.registered_at ?? null };
}

/**
 * The rep's own playbook entry for the first raised problem that has one. Matched by
 * the problem's exact wording (ignoring case): nothing is guessed, so what the prospect
 * reads is only ever what the rep wrote.
 */
async function entriesFor(userId: string) {
  return readMany(
    'playbook read',
    await serviceClient()
      .from('playbook_entries')
      .select('problem, why, checks, resource_url, headline, price, is_default')
      .eq('user_id', userId)
      .order('created_at')
      .order('id'),
  );
}

function playbookFor(
  data: Awaited<ReturnType<typeof entriesFor>>,
  problems: string[],
): Playbook | null {
  const wanted = problems.map((p) => p.trim().toLowerCase()).filter(Boolean);
  for (const problem of wanted) {
    const hit = data.find((e) => e.problem.trim().toLowerCase() === problem);
    if (hit && (hit.why || hit.checks.length > 0 || hit.resource_url)) {
      return { why: hit.why, checks: hit.checks, resourceUrl: hit.resource_url };
    }
  }
  return null;
}

/** The profile columns every rep-facing page and gate reads. */
const REP_PROFILE_COLUMNS =
  'full_name, title, photo_url, booking_url, linkedin_url, review_before_live, contact_form, phone, contact_email, timezone, followup_prefs';

function toRepProfile(profile: Row<'profiles'>): RepProfile {
  const followupPrefs = parseFollowupPrefs(profile.followup_prefs);
  return {
    fullName: profile.full_name,
    title: profile.title,
    photoUrl: profile.photo_url,
    bookingUrl: profile.booking_url,
    linkedinUrl: profile.linkedin_url,
    callPhone: followupPrefs.phone_off ? null : (profile.phone ?? null),
    whatsappPhone: offeredChannels(followupPrefs).includes('whatsapp')
      ? (profile.phone ?? null)
      : null,
    contactEmail: profile.contact_email ?? null,
    timezone: profile.timezone ?? 'UTC',
    reviewBeforeLive: profile.review_before_live,
    contactForm: parseContactForm(profile.contact_form),
    followupPrefs,
  };
}

/** The gate's view of a rep: the profile only (see resolveGate). Null when there is none. */
async function repFaceLite(
  userId: string,
): Promise<{ rep: RepProfile; business: BusinessProfile | null; showcase: Showcase } | null> {
  const profile = readOne(
    'rep profile read',
    await serviceClient()
      .from('profiles')
      .select(REP_PROFILE_COLUMNS)
      .eq('id', userId)
      .maybeSingle<Row<'profiles'>>(),
  );
  return profile ? { rep: toRepProfile(profile), business: null, showcase: EMPTY_SHOWCASE } : null;
}

const EMPTY_SHOWCASE: Showcase = { items: [], quote: null };

/** The rep's public face: what any page on their card may show about them. */
async function repFace(
  userId: string,
): Promise<{ rep: RepProfile; business: BusinessProfile | null; showcase: Showcase } | null> {
  const db = serviceClient();

  const [profileRes, businessRes, showcase] = await Promise.all([
    db.from('profiles').select(REP_PROFILE_COLUMNS).eq('id', userId).maybeSingle<Row<'profiles'>>(),
    db
      .from('business_profiles')
      .select('company_name, tagline, logo_url, services, website')
      .eq('user_id', userId)
      .maybeSingle(),
    // The showcase is optional garnish: if it cannot be read, the page still opens
    // without it rather than turning into "unavailable".
    loadShowcase(userId).catch((error: unknown): Showcase => {
      console.error(
        JSON.stringify({
          event: 'showcase_unavailable',
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return EMPTY_SHOWCASE;
    }),
  ]);
  const profile = readOne('rep profile read', profileRes);
  const business = readOne('rep business read', businessRes);

  if (!profile) return null;

  return {
    rep: toRepProfile(profile),
    business: business
      ? {
          companyName: business.company_name,
          tagline: business.tagline,
          logoUrl: business.logo_url,
          services: boundedServices(business.services ?? []),
          website: business.website,
        }
      : null,
    showcase,
  };
}

/**
 * The prospect page for one of the rep's own sessions — "Preview as the prospect"
 * (§14.5). Scoped by user_id, so a rep can only ever preview their own. Null when
 * the session is not theirs, not active, or cannot be rendered.
 *
 * Reading this is not a tap: nothing here records a view (§10.4).
 */
export async function previewForRep(
  userId: string,
  sessionId: string,
  leadPageCode?: string | null,
): Promise<ProspectResolved | null> {
  const db = serviceClient();

  const session = readOne(
    'preview session read',
    await db
      .from('sessions')
      .select(`${PROSPECT_SESSION_COLUMNS}, card_id`)
      .eq('id', sessionId)
      .eq('user_id', userId)
      .eq('status', 'active')
      // A prospect who asked for removal is hidden from the rep until restored.
      .is('erasure_requested_at', null)
      .maybeSingle<ProspectSession & { card_id: string | null }>(),
  );

  if (!session) return null;
  if (leadPageCode) {
    const resolved = await prospectView(leadPageCode, session, true, false, true);
    return resolved.audience === 'prospect' ? resolved : null;
  }
  if (!session.card_id) {
    const resolved = await prospectView('', session, true);
    return resolved.audience === 'prospect' ? resolved : null;
  }

  const card = readOne(
    'preview card read',
    await db
      .from('cards')
      .select('code')
      .eq('id', session.card_id)
      .eq('user_id', userId)
      .maybeSingle(),
  );

  if (!card) return null;

  const resolved = await prospectView(card.code, session, true);
  return resolved.audience === 'prospect' ? resolved : null;
}

/**
 * The rep behind a card, for "Save the rep's contact". Only the REP's own details
 * are read — the vCard route never touches the prospect's (§ Phase 5).
 *
 * Same visibility as the page: an unverified (written, not checked) sticker shows the
 * owner's portfolio, which offers Save contact, so it serves the owner's contact too
 * without reading a session or adding an event note. A verified card with no live
 * session also serves the rep's contact without the event note.
 */
export async function contactForCode(code: string): Promise<ContactCard | null> {
  const db = serviceClient();

  const card = readOne(
    'contact card read',
    await db
      .from('cards')
      .select(
        'id, user_id, status, written_at, verified_at, screen_issued_at, prospect_details_removed, lead_page, lead_page_session_id',
      )
      .eq('code', code)
      .maybeSingle(),
  );
  if (!card || card.prospect_details_removed) return null;
  // A written-but-unverified sticker has no live prospect to speak of: the contact is
  // the owner's own, with no session or event read at all.
  const live =
    !card.screen_issued_at && isUnverifiedSticker(card)
      ? null
      : readOne(
          'contact session read',
          await db
            .from('sessions')
            .select('id, user_id, event_id, erasure_requested_at')
            .eq(card.lead_page_session_id ? 'id' : 'card_id', card.lead_page_session_id ?? card.id)
            .eq('status', 'active')
            .maybeSingle(),
        );
  if (live?.erasure_requested_at || !(await mayOpenCard(card, code, live))) return null;
  if (card.lead_page && (!live || live.user_id !== card.user_id || card.status === 'voided'))
    return null;
  // No live prospect: the card is the rep's own business card, so the contact
  // is still theirs — just without "Met at {event}".
  const session = live ?? { user_id: card.user_id, event_id: null };

  const [profileRes, businessRes, eventRes] = await Promise.all([
    db
      .from('profiles')
      .select('full_name, title, phone, contact_email, linkedin_url, followup_prefs')
      .eq('id', session.user_id)
      .maybeSingle(),
    db
      .from('business_profiles')
      .select('company_name, website')
      .eq('user_id', session.user_id)
      .maybeSingle(),
    session.event_id
      ? db.from('events').select('name').eq('id', session.event_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const profile = readOne('contact profile read', profileRes);
  const business = readOne('contact business read', businessRes);
  const event = readOne('contact event read', eventRes);
  if (!profile) return null;

  return {
    fullName: profile.full_name,
    title: profile.title,
    company: business?.company_name ?? null,
    // Phone off also keeps the rep's number off the card a prospect saves.
    phone: parseFollowupPrefs(profile.followup_prefs).phone_off ? null : profile.phone,
    email: profile.contact_email,
    linkedinUrl: linkedinHref(profile.linkedin_url),
    website: publicWebsiteHref(business?.website),
    note: publicEventName(event?.name) ? `Met at ${publicEventName(event?.name)}` : null,
  };
}

/**
 * The pitch text the prospect page is showing right now: the rep's edit, the
 * researched pitch, or the template. Shared by the rep's preview (the starting
 * point for an edit) and "email me this page", so both say what the page says.
 */
export function shownPitch(resolved: ProspectResolved): string {
  if (resolved.view.state === 'completed') return resolved.view.pitch;

  const { session, business, eventName, rep } = resolved;
  const repFirstName = rep.fullName.trim().split(/\s+/)[0] || rep.fullName;
  return templatePitch({
    prospectName: session.prospect_name,
    prospectCompany: session.prospect_company,
    problems: session.problems,
    customProblems: null,
    hasTypedConversation: Boolean(session.custom_problems?.trim()),
    repName: repFirstName,
    businessName: business?.companyName ?? null,
    services: business?.services ?? [],
    eventName,
    hasBooking: Boolean(parseBookingUrl(rep.bookingUrl)),
  });
}
