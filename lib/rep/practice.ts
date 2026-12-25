import { draftForChannel } from '@/lib/followup/draft';
import { hasOffer, topicKey, type OfferCard } from './offer-fields';

/** Rehearsal data has no recipient, card code or session ID. */
export const PRACTICE_PERSON = {
  name: 'Sam Example',
  first: 'Sam',
  initials: 'SE',
  event: 'Practice Expo',
} as const;

export function practicePreview(repName: string, businessName: string | null, offers: OfferCard[]) {
  const topic =
    offers.find((card) => card.headline.trim())?.topic ?? offers[0]?.topic ?? 'Saving time';
  const offer =
    offers.find((card) => topicKey(card.topic) === topicKey(topic) && hasOffer(card)) ??
    offers.find((card) => card.isDefault && hasOffer(card)) ??
    null;
  const followup = draftForChannel('email', {
    prospectName: PRACTICE_PERSON.name,
    repFullName: repName,
    eventName: PRACTICE_PERSON.event,
    problem: topic,
    businessName,
    offer,
    links: { page: 'https://example.test/your-page', booking: 'https://example.test/book' },
  });
  return { topic, offer, followup };
}
