import { draftForChannel, type FollowupInput } from '@/lib/followup/draft';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import { emailHref, phoneHref, whatsappHref } from '@/lib/landing/contact-links';

/** What the one main action does for a channel. `href` null = no way to reach them this way. */
export type ReachTarget = {
  href: string | null;
  /** The draft to show or prefill; null for a call. */
  text: string | null;
  /** LinkedIn only: no profile link, so href is a LinkedIn people search for the name. */
  search?: boolean;
};

type Contact = {
  prospect_name: string | null;
  linkedin_url: string | null;
  prospect_email: string | null;
  prospect_phone: string | null;
  prospect_submitted_email: string | null;
  prospect_submitted_phone: string | null;
};

/**
 * The action for every channel of one lead, built on the server so the browser only chooses
 * between ready links. The contact the prospect gave for the channel they asked for wins.
 * Every href is built from validated helpers or the fixed LinkedIn search URL.
 */
export function reachTargets(
  session: Contact,
  asked: { channel: RequestChannel; contact: string } | null,
  draftInput: Omit<FollowupInput, 'channel'>,
): Record<RequestChannel, ReachTarget> {
  const given = (channel: RequestChannel) => (asked?.channel === channel ? asked.contact : null);
  const phone =
    (phoneHref(session.prospect_phone) ? session.prospect_phone : null) ??
    session.prospect_submitted_phone;
  const draft = (channel: RequestChannel) => draftForChannel(channel, draftInput);

  const profile = linkedinProfileHref(given('linkedin') ?? session.linkedin_url);
  const name = session.prospect_name?.trim();
  const search = name
    ? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(name)}`
    : null;

  const waBase = whatsappHref(given('whatsapp') ?? phone);
  const waText = draft('whatsapp')?.text ?? '';
  const mail = emailHref(
    given('email') ?? session.prospect_email ?? session.prospect_submitted_email,
  );
  const mailDraft = draft('email');
  const tel = phoneHref(given('call') ?? phone);
  const sms = phoneHref(given('text') ?? phone)?.replace(/^tel:/, 'sms:') ?? null;

  return {
    linkedin: {
      href: profile ?? search,
      text: draft('linkedin')?.text ?? null,
      ...(profile ? {} : { search: true }),
    },
    whatsapp: {
      href: waBase ? `${waBase}?text=${encodeURIComponent(waText)}` : null,
      text: waText,
    },
    email: {
      href: mail
        ? `${mail}?subject=${encodeURIComponent(mailDraft?.subject ?? '')}&body=${encodeURIComponent(mailDraft?.text ?? '')}`
        : null,
      text: mailDraft?.text ?? null,
    },
    call: { href: tel, text: null },
    text: { href: sms, text: waText },
  };
}
