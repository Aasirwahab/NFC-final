/**
 * The validation-free half of prospect requests: safe to import from browser
 * components without shipping zod to every prospect's phone. prospect-requests.ts
 * re-exports all of this and adds the schema and the strict server-side contact
 * normaliser. Never import zod, prospect-requests or prospect-answers at runtime here.
 */

export const REQUEST_CONSENT_VERSION = '2026-12-10-v2';
export const requestChannels = ['linkedin', 'whatsapp', 'email', 'text', 'call'] as const;
export type RequestChannel = (typeof requestChannels)[number];
export type RequestKind = 'call' | 'details';
export type BestTime = 'today' | 'tomorrow_morning' | 'this_week';
export type RequestSnapshot = { id: string; channel: RequestChannel; contact: string };

export function sameRequest(expected: RequestSnapshot | null, current: RequestSnapshot | null) {
  return expected
    ? current?.id === expected.id &&
        current.channel === expected.channel &&
        current.contact === expected.contact
    : current === null;
}

export const channelLabels: Record<RequestChannel, string> = {
  linkedin: 'LinkedIn',
  call: 'Call',
  text: 'Text',
  whatsapp: 'WhatsApp',
  email: 'Email',
};
export const bestTimeLabels: Record<BestTime, string> = {
  today: 'Today',
  tomorrow_morning: 'Tomorrow morning',
  this_week: 'This week',
};

const consentVerb: Record<RequestChannel, string> = {
  linkedin: 'message me on LinkedIn',
  whatsapp: 'message me on WhatsApp',
  email: 'email me',
  text: 'text me',
  call: 'call me',
};

/** The tick-box wording is per channel: an email cannot silently become a text. */
export function requestConsent(first: string, channel: RequestChannel): string {
  return `I agree ${first} may ${consentVerb[channel]} about this request.`;
}

/** What the visitor is asked to enter for each channel, and how it is sent. */
export const channelField: Record<
  RequestChannel,
  { label: string; hint: string | null; sent: string }
> = {
  linkedin: {
    label: 'Your LinkedIn profile URL',
    hint: 'In LinkedIn: open your profile → ⋯ → Share profile → Copy link.',
    sent: 'LinkedIn link',
  },
  email: { label: 'Email address', hint: null, sent: 'email address' },
  whatsapp: { label: 'Phone number', hint: null, sent: 'phone number' },
  text: { label: 'Phone number', hint: null, sent: 'phone number' },
  call: { label: 'Phone number', hint: null, sent: 'phone number' },
};

const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
/** Browser-side shape only; the server canonicalises with linkedinProfileHref. */
const LINKEDIN_PASTE = /^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#\s]+/i;
const E164 = /^\+[1-9]\d{6,14}$/;
const UK_MOBILE = /^\+447[1-57-9]\d{8}$/;

/** The format persisted for message recipients, preserving the existing UK mobile ranges. */
export function isRequestMessageNumber(value: string): boolean {
  return value.startsWith('+44') ? UK_MOBILE.test(value) : E164.test(value);
}

/**
 * Browser-side gate only: the right kind of contact for the channel. The server
 * re-checks with the strict normaliser, so this never decides what is stored.
 */
export function looksLikeRequestContact(channel: RequestChannel, value: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const trimmed = value.trim();
  if (channel === 'email') return trimmed.length <= 254 && EMAIL.test(trimmed.toLowerCase());
  if (channel === 'linkedin') return LINKEDIN_PASTE.test(trimmed);
  if (channel === 'call')
    return /^\+?[\d ().-]+$/.test(trimmed) && /^\d{7,15}$/.test(trimmed.replace(/\D/g, ''));
  const digits = trimmed.replace(/[ ().-]/g, '').replace(/^00/, '+');
  return E164.test(digits) || /^\d{4,15}$/.test(digits);
}
