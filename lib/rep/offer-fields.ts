import { z } from 'zod';
import { OFFER_LIMITS } from '@/lib/domain/offer';

export const topicKey = (topic: string) => topic.trim().toLowerCase();

export function exampleUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 300
      ? url.href
      : '';
  } catch {
    return '';
  }
}

const offerSchema = z.object({
  topic: z.string().trim().min(2).max(200),
  headline: z.string().trim().max(OFFER_LIMITS.headline),
  price: z.string().trim().max(OFFER_LIMITS.price),
  example: z
    .string()
    .trim()
    .max(300)
    .refine((value) => !value || exampleUrl(value))
    .transform(exampleUrl),
  steps: z.array(z.string().trim().max(200)).max(3),
});
export type OfferFields = z.infer<typeof offerSchema>;
export type OfferCard = OfferFields & { isDefault: boolean };
export type OfferDraft = Pick<OfferFields, 'topic' | 'headline' | 'price' | 'example'>;

export const blankOffer = (topic: string): OfferFields => ({
  topic,
  headline: '',
  price: '',
  example: '',
  steps: [],
});

export const hasOffer = (offer: OfferFields) =>
  Boolean(
    offer.headline.trim() ||
    offer.price.trim() ||
    offer.example.trim() ||
    offer.steps.some((step) => step.trim()),
  );

const submission = z.object({
  cards: z.array(offerSchema).max(100),
  defaultTopic: z.string().trim().min(2).max(200).optional(),
});

export function readOfferForm(form: FormData) {
  try {
    const result = submission.safeParse(JSON.parse(String(form.get('offers') ?? '{"cards":[]}')));
    if (
      result.success &&
      new Set(result.data.cards.map((card) => topicKey(card.topic))).size ===
        result.data.cards.length
    )
      return result.data;
  } catch {
    // Invalid form payload.
  }
  return null;
}
