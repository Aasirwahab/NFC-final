/**
 * The four render states of the landing page (spec §16).
 *
 * PURE. It maps an enrichment status onto what the prospect sees, and it is a
 * closed union so the page cannot forget to handle one of them.
 *
 * | state      | what the prospect sees                                  |
 * |------------|---------------------------------------------------------|
 * | completed  | the researched pitch — the intended experience           |
 * | crafting   | "Putting something together for you — one moment."       |
 * | failed     | the deterministic template pitch; they cannot tell       |
 * | pending    | a warm generic page; honest, still useful                |
 */

import { hasConversation } from '@/lib/domain/pitch';

export type ProspectView =
  | { state: 'completed'; pitch: string }
  | { state: 'crafting' }
  | { state: 'failed' }
  | { state: 'pending' };

/**
 * Whether a rep who reviews before publishing still owes an approval. Only a
 * finished pitch (written or template) that existed when the rep approved is
 * released: while a new run is queued or processing, or once a newer one has
 * landed, the prospect sees the holding page again. PURE.
 */
export function heldForReview(
  reviewBeforeLive: boolean,
  session: {
    enrichment_status: string;
    details_revision: number;
    pitch_approved_revision: number | null;
  },
): boolean {
  if (!reviewBeforeLive) return false;
  const finished =
    session.enrichment_status === 'completed' || session.enrichment_status === 'failed';
  // Every re-run bumps details_revision, so an approval only covers the run it saw.
  return !(finished && session.pitch_approved_revision === session.details_revision);
}

/**
 * The page's held rule, in one place: the rep's own words always go live, and
 * otherwise `heldForReview` decides. The page, the status poll, the chat and
 * every action route use this, so none can drift from what the page shows. PURE.
 */
export function isHeld(
  reviewBeforeLive: boolean,
  session: {
    rep_pitch?: string | null;
    enrichment_status: string;
    details_revision: number;
    pitch_approved_revision: number | null;
  },
): boolean {
  return !session.rep_pitch?.trim() && heldForReview(reviewBeforeLive, session);
}

/**
 * What a prospect's tap gets for a lead that has a card: no page yet (details not saved, or no
 * conversation), the holding page (the rep has not approved), or the page itself. The landing
 * loader and the rep's progress bar both read this, so "Live" can never mean more than the page.
 */
export function pageAvailability(
  session: {
    details_completed_at: string | null;
    problems: readonly string[] | null;
    custom_problems?: string | null;
    rep_pitch?: string | null;
    enrichment_status: string;
    details_revision: number;
    pitch_approved_revision: number | null;
  },
  reviewBeforeLive: boolean,
): 'no_details' | 'held' | 'ready' {
  if (!session.details_completed_at || !hasConversation(session)) return 'no_details';
  return isHeld(reviewBeforeLive, session) ? 'held' : 'ready';
}

/**
 * Whether a card can show its page at all (the pure part of the landing page's card checks):
 * the prospect's details have not been removed, and a written sticker is verified. The browser
 * binding of a Phone Card is checked per tap and cannot be known here.
 */
export function cardServesPage(card: {
  status: string;
  written_at: string | null;
  verified_at: string | null;
  screen_issued_at: string | null;
  prospect_details_removed: boolean;
}): boolean {
  if (card.prospect_details_removed) return false;
  return Boolean(card.screen_issued_at) || !isUnverifiedSticker(card);
}

/**
 * A written sticker awaiting verification shows the owner's portfolio and contact
 * card. It can collect portfolio leads, while brief actions stay gated. PURE.
 */
export function isUnverifiedSticker(
  card: { status: string; written_at: string | null; verified_at: string | null } | null,
): boolean {
  return Boolean(card && card.status === 'available' && card.written_at && !card.verified_at);
}

export function viewForSession(
  session: {
    enrichment_status: string;
    generated_pitch: string | null;
    /** The rep's own edit (§14.5). When set, it IS the pitch, whatever the status. */
    rep_pitch?: string | null;
  },
  /** The rep asked to review pitches and has not approved this one yet. */
  held = false,
): ProspectView {
  // The rep has read and rewritten this pitch themselves. Nothing the pipeline
  // does afterwards — a retry, a failure, a fresh pitch — replaces their words.
  if (session.rep_pitch?.trim()) return { state: 'completed', pitch: session.rep_pitch };

  // Held for review: the warm page, never the generated or template pitch, until
  // the rep approves it or writes their own.
  if (held) return { state: 'pending' };

  switch (session.enrichment_status) {
    case 'completed':
      // A completed session with no pitch should be impossible, but rendering a
      // blank page because of it would be the one failure this product cannot
      // have. Fall through to the deterministic template instead.
      return session.generated_pitch?.trim()
        ? { state: 'completed', pitch: session.generated_pitch }
        : { state: 'failed' };
    case 'queued':
    case 'processing':
      return { state: 'crafting' };
    case 'failed':
      return { state: 'failed' };
    case 'pending':
    default:
      // An unrecognised status — a future migration adding one — must not take
      // the landing page down.
      return { state: 'pending' };
  }
}
