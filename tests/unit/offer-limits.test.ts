import { expect, it } from 'vitest';
import { OFFER_LIMITS, offerSchema } from '@/lib/domain/offer';
import { readOfferForm } from '@/lib/rep/offer-fields';

const form = (headline: string, price: string) => {
  const data = new FormData();
  data.set(
    'offers',
    JSON.stringify({ cards: [{ topic: 'Lunch orders', headline, price, example: '', steps: [] }] }),
  );
  return readOfferForm(data);
};

it('lets setup save exactly what the prospect page can show', () => {
  const headline = 'h'.repeat(OFFER_LIMITS.headline);
  const price = 'p'.repeat(OFFER_LIMITS.price);
  expect(form(headline, price)).not.toBeNull();
  expect(offerSchema.safeParse({ problem: 'Lunch orders', headline, price }).success).toBe(true);
  expect(form(`${headline}h`, price)).toBeNull();
  expect(form(headline, `${price}p`)).toBeNull();
});
