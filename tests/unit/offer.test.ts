import { expect, it } from 'vitest';
import { offerSchema } from '@/lib/domain/offer';
import { chooseOffer, offerMoment } from '@/lib/landing/offer';
import { offerEmail } from '@/lib/email/offer-email';

const entries = [
  offerSchema.parse({ problem: 'Other', headline: 'Default', is_default: true }),
  offerSchema.parse({ problem: 'Orders', headline: 'Order faster' }),
];
it.each([
  [[' ORDERS '], null, 'Order faster'],
  [['unknown', 'Orders'], null, 'Order faster'],
  [[], null, 'Default'],
  [['Unknown'], null, 'Default'],
  [['Orders'], 'Investor: next round', null],
  [['Orders'], 'Personal chat', null],
  [['Hiring'], null, null],
  [['Orders'], 'Networking: introductions', null],
] as const)('chooses by selected topics %j and intent %s', (topics, typed, want) => {
  expect(chooseOffer(entries, topics, typed)?.headline ?? null).toBe(want);
});
it('requires a headline and rejects unsafe examples', () => {
  expect(
    chooseOffer([offerSchema.parse({ problem: 'Old', why: 'Private' })], ['Old'], null),
  ).toBeNull();
  expect(
    offerSchema.safeParse({ problem: 'Orders', resource_url: 'javascript:alert(1)' }).success,
  ).toBe(false);
});
const now = Date.parse('2026-12-22T12:00:00Z');
it.each([
  [null, true, 'stand'],
  ['bad', true, 'stand'],
  ['2026-12-22T11:00:01Z', true, 'stand'],
  ['2026-12-22T11:00:00Z', true, 'later'],
  ['2026-12-21T12:00:00Z', false, 'stand'],
] as const)('switches at one hour from %s when offered %s', (date, offered, want) => {
  expect(offerMoment(offered ? chooseOffer(entries, [], null) : null, date, now)).toBe(want);
});
it('emails the offer in both formats without interpreting markup', () => {
  const mail = offerEmail(
    {
      headline: '<b>Orders</b>',
      price: '£49',
      steps: ['Order', 'Print'],
      example: 'https://example.com/try',
    },
    'Alex',
  );
  for (const body of [mail.text, mail.html])
    for (const line of ['£49', 'Order', 'Print', 'https://example.com/try'])
      expect(body).toContain(line);
  expect(mail.html).not.toContain('<b>');
});
it('reads onboarding price', () =>
  expect(
    chooseOffer(
      [offerSchema.parse({ problem: 'Lunch', headline: 'Fast', price: '£49', is_default: true })],
      [],
      null,
    )?.price,
  ).toBe('£49'));
