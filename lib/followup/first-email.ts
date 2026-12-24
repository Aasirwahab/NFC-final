import { parseBookingUrl } from '@/lib/booking/link';
import { greeting, publicEventName, wordCount } from '@/lib/domain/pitch';
import type { Offer } from '@/lib/landing/offer';
import { exampleUrl } from '@/lib/rep/offer-fields';

export type FirstEmailLinks = { page: string | null; booking: string | null };

export function firstEmailLinks(
  appUrl: string,
  code: string | null,
  booking: string | null | undefined,
): FirstEmailLinks {
  return {
    page: code ? new URL(`/c/${encodeURIComponent(code)}`, appUrl).toString() : null,
    booking: parseBookingUrl(booking) ? booking!.trim() : null,
  };
}

export function firstEmailLinkLines(links: FirstEmailLinks) {
  return [
    ...(links.page ? [{ label: 'Your page', href: links.page }] : []),
    ...(links.booking ? [{ label: 'Book a time', href: links.booking }] : []),
  ];
}

export function offerEmailDraft(input: {
  prospectName: string | null;
  repFullName: string;
  eventName: string | null;
  offer: Pick<Offer, 'headline' | 'price' | 'example'>;
}) {
  const event = publicEventName(input.eventName);
  const helloAgain = 'Good to meet you';
  const subject = event ? `${helloAgain} at ${event}` : helloAgain;
  const example = input.offer.example && exampleUrl(input.offer.example);
  const offer = [
    input.offer.headline.trim(),
    input.offer.price?.trim(),
    example && `Example: ${example}`,
  ]
    .filter(Boolean)
    .join('\n');
  const sign = input.repFullName.trim().split(/\s+/)[0];
  const hello = greeting(input.prospectName);
  const close =
    "If you'd like to see how this might work for you, just reply and tell me what you need.";
  const intro = "Here's a quick look at what I offer, in case it's useful.";
  const build = (opening: string, includeIntro: boolean) =>
    [hello, [opening, includeIntro ? intro : null].filter(Boolean).join(' '), offer, close, sign]
      .filter(Boolean)
      .join('\n\n');
  const limit = 72;
  const withEvent = build(`${subject}.`, true);
  const withoutEvent = build(`${helloAgain}.`, true);
  const body =
    [withEvent, withoutEvent].find((draft) => wordCount(draft) <= limit) ??
    build(`${helloAgain}.`, false);
  return { subject: subject.slice(0, 100).trim(), body };
}
