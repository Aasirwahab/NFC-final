/**
 * The v0.4 follow-up composer: channels, hand-off links and the limits each channel needs.
 * PURE: safe to import from browser components. Nothing here sends anything; the rep sends from
 * their own app and tells us afterwards.
 */
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import { emailHref, phoneHref, whatsappHref } from '@/lib/landing/contact-links';

export const composerChannels = ['email', 'whatsapp', 'sms', 'linkedin'] as const;
export type ComposerChannel = (typeof composerChannels)[number];

export const composerChannelLabels: Record<ComposerChannel, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  sms: 'Text',
  linkedin: 'LinkedIn',
};

export const EMAIL_SUBJECT_MAX = 60;
export const EMAIL_BODY_MAX_WORDS = 100;
export const LINKEDIN_NOTE_MAX = 200;
export const DEFAULT_SUBJECT = 'Good to meet you';

/** The prospect's validated contact for each channel; null = no way to reach them that way. */
export type ComposerContacts = Record<ComposerChannel, string | null>;

/** Where the missing detail is filled in on the Details tab (the field's id). */
export const detailsField: Record<ComposerChannel, string> = {
  email: 'email',
  whatsapp: 'phone',
  sms: 'phone',
  linkedin: 'linkedin',
};

export function toComposerChannel(channel: RequestChannel | null): ComposerChannel | null {
  if (channel === 'text') return 'sms';
  if (channel === 'call' || channel === null) return null;
  return channel;
}

/**
 * Contacts, validated. The contact the prospect gave for the channel they asked for wins.
 * LinkedIn is the lead's CONFIRMED person profile only (`confirmedLinkedin`): never a stored URL
 * nobody confirmed, one from a request, or a search for their name, which can land on a namesake.
 */
export function composerContacts(
  session: {
    prospect_email: string | null;
    prospect_phone: string | null;
    prospect_submitted_email: string | null;
    prospect_submitted_phone: string | null;
  },
  asked: { channel: RequestChannel; contact: string } | null,
  confirmedLinkedin: string | null,
): ComposerContacts {
  const given = (channel: RequestChannel) => (asked?.channel === channel ? asked.contact : null);
  const phone =
    (phoneHref(session.prospect_phone) ? session.prospect_phone : null) ??
    session.prospect_submitted_phone;
  const mail = emailHref(
    given('email') ?? session.prospect_email ?? session.prospect_submitted_email,
  );
  const wa = whatsappHref(given('whatsapp') ?? phone);
  const sms = phoneHref(given('text') ?? phone);
  return {
    email: mail ? mail.slice('mailto:'.length) : null,
    whatsapp: wa ? wa.slice('https://wa.me/'.length) : null,
    sms: sms ? sms.slice('tel:'.length) : null,
    linkedin: linkedinProfileHref(confirmedLinkedin),
  };
}

/** The best channel to start on: the one asked for or picked, if reachable, else the first that is. */
export function bestChannel(
  contacts: ComposerContacts,
  preferred: ComposerChannel | null,
): ComposerChannel {
  if (preferred && contacts[preferred]) return preferred;
  return composerChannels.find((c) => contacts[c]) ?? preferred ?? 'email';
}

export const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** Why this text cannot be handed off on this channel, or null when it can. */
export function handoffBlock(
  channel: ComposerChannel,
  body: string,
  subject: string | null,
): string | null {
  if (!body.trim()) return 'Write a message first.';
  if (channel === 'linkedin' && body.length > LINKEDIN_NOTE_MAX)
    return `LinkedIn invitations take ${LINKEDIN_NOTE_MAX} characters. Shorten it to send.`;
  if (channel === 'email') {
    if ((subject ?? '').trim().length > EMAIL_SUBJECT_MAX)
      return `Keep the subject to ${EMAIL_SUBJECT_MAX} characters.`;
    if (wordCount(body) > EMAIL_BODY_MAX_WORDS)
      return `Keep the email to ${EMAIL_BODY_MAX_WORDS} words so every mail app opens it whole.`;
  }
  return null;
}

/** mailto bodies use CRLF line breaks (RFC 6068). */
const crlf = (text: string) => text.replace(/\r?\n/g, '\r\n');

/**
 * The link that opens the rep's app with the message ready, or null. Every user-supplied part is
 * percent-encoded as one component, so names or bodies with `&`, `?`, `#`, `%` or line breaks
 * can never add a field (a cc:, a second body) or change the address.
 *
 * SMS has no reliable body prefill across phones: it opens Messages and the composer copies.
 * LinkedIn opens the profile; the composer copies the note first.
 */
export function handoffHref(
  channel: ComposerChannel,
  contacts: ComposerContacts,
  body: string,
  subject: string | null,
): string | null {
  const to = contacts[channel];
  if (!to || handoffBlock(channel, body, subject)) return null;
  switch (channel) {
    case 'email':
      return `mailto:${to}?subject=${encodeURIComponent((subject ?? '').trim())}&body=${encodeURIComponent(crlf(body))}`;
    case 'whatsapp':
      return `https://wa.me/${to}?text=${encodeURIComponent(body)}`;
    case 'sms':
      return `sms:${to}`;
    case 'linkedin':
      return to;
  }
}

/** The action button's words. */
export const handoffLabel: Record<ComposerChannel, string> = {
  email: 'Open email',
  whatsapp: 'Open WhatsApp',
  sms: 'Copy & open Messages',
  linkedin: 'Copy & open LinkedIn',
};

/** Channels whose hand-off copies the text first (the app can't be prefilled). */
export const copiesFirst = (channel: ComposerChannel) =>
  channel === 'sms' || channel === 'linkedin';

export const REMINDER_COPY = 'Reminders stop when a reply is recorded or a booking is confirmed.';

/** Open only after the server has recorded and rechecked the hand-off. */
export async function handoffAfterCheck<T>(
  check: () => Promise<T>,
  open: (result: T) => void,
): Promise<T> {
  const result = await check();
  open(result);
  return result;
}

export function pinnedOwnKey(
  pinned: {
    channel: ComposerChannel;
    body: string;
    subject: string | null;
    versionId: string;
  } | null,
) {
  return pinned
    ? {
        key: JSON.stringify([
          pinned.channel,
          pinned.body,
          pinned.channel === 'email' ? (pinned.subject ?? '') : null,
        ]),
        id: pinned.versionId,
      }
    : null;
}
