import { offerSchema, type OfferEntry } from '@/lib/domain/offer';
import { wrongForSales } from './artefact';

export type Offer = {
  headline: string;
  price: string | null;
  steps: string[];
  example: string | null;
};

export function chooseOffer(
  entries: readonly OfferEntry[],
  topics: readonly string[],
  typedConversation: string | null,
): Offer | null {
  if (
    wrongForSales({ topics, typedConversation }) ||
    [...topics, typedConversation].some((t) => /\bpersonal\b/i.test(t ?? ''))
  )
    return null;
  const offers = entries.flatMap((entry) => {
    const parsed = offerSchema.safeParse(entry);
    return parsed.success && parsed.data.headline ? [parsed.data] : [];
  });
  const match =
    topics
      .map((t) => t.trim().toLowerCase())
      .map((t) => offers.find((e) => e.problem.toLowerCase() === t))
      .find(Boolean) ?? offers.find((e) => e.is_default);
  return match?.headline
    ? {
        headline: match.headline,
        price: match.price,
        steps: match.checks,
        example: match.resource_url,
      }
    : null;
}

export function offerMoment(
  offer: Offer | null | undefined,
  firstViewedAt: string | null,
  now: number,
) {
  return offer && firstViewedAt && now - Date.parse(firstViewedAt) >= 60 * 60 * 1000
    ? 'later'
    : 'stand';
}
