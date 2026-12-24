import type { FollowupChannel } from '@/lib/domain/followup-prefs';

/**
 * The one-field capture: words and small rules shared by the page and its endpoint. Safe to
 * import from browser components (no zod, nothing private).
 */

/** Bumped whenever the consent line shown beside the button changes. */
export const CAPTURE_CONSENT_VERSION = 'capture-2026-12-24';

/** The same, for the consent line of the rep's own details form (/answers). */
export const DETAILS_FORM_CONSENT_VERSION = 'details-form-2026-12-24';

export type ContactKind = 'email' | 'phone';

/**
 * main: there is no note, so this is what the page is for.
 * note: there is a note, but the rep has no way to reach them.
 * swap: the rep's own card, where nothing is known about the visitor.
 */
export type CaptureMode = 'main' | 'note' | 'swap';

/** Says only what is true: "what you talked about" needs a conversation the rep recorded. */
export function captureCopy(mode: CaptureMode, first: string, talked: boolean) {
  if (mode === 'note') return { title: `Where should ${first} send this?`, button: 'Send' };
  return mode === 'main' && talked
    ? { title: `${first} will send you what you talked about`, button: 'Send it to me' }
    : { title: `Swap details with ${first}`, button: 'Swap details' };
}

/** The agreement, shown beside the button. Followed on the page by the privacy link. */
export const captureConsent = (first: string) =>
  `By tapping you agree ${first} may contact you using this, only to follow up.`;

const CHANNELS: Record<ContactKind, FollowupChannel[]> = {
  // An email address does not say where someone is on LinkedIn.
  email: ['email'],
  phone: ['whatsapp', 'call'],
};

/** The rep's own channels that work with what the visitor just gave, in the rep's order. */
export function preferenceChannels(kind: ContactKind, offered: readonly FollowupChannel[]) {
  return offered.filter((channel) => CHANNELS[kind].includes(channel));
}

export const PREFERENCE_LABEL = 'Best way to reach me';

export const OFFER_CONSENT_VERSION = 'offer-copy-2026-12-24';
export const CALLBACK_CONSENT_VERSION = 'offer-reply-2026-12-24';
