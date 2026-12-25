import { z } from 'zod';

export const OFFER_LIMITS = {
  problem: 200,
  headline: 100,
  price: 100,
  checks: 3,
  step: 200,
  resource_url: 300,
} as const;
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/);
const optionalLine = (max: number) =>
  line(max)
    .nullish()
    .transform((value) => value || null);

// Same field names as playbook_entries. A headline opts an entry into public offers.
export const offerSchema = z.object({
  problem: line(OFFER_LIMITS.problem).min(2),
  headline: optionalLine(OFFER_LIMITS.headline),
  price: optionalLine(OFFER_LIMITS.price),
  checks: z.array(line(OFFER_LIMITS.step).min(1)).max(OFFER_LIMITS.checks).default([]),
  resource_url: optionalLine(OFFER_LIMITS.resource_url).refine((value) => {
    if (!value) return true;
    const url = URL.parse(value);
    return value.startsWith('https://') && !!url && !url.username && !url.password;
  }),
  is_default: z.boolean().default(false),
});
export type OfferEntry = z.output<typeof offerSchema>;
