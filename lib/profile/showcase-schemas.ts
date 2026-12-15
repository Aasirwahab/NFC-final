import { z } from 'zod';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const title = z.string().trim().min(1).max(120);

export const linkBodySchema = z.object({
  kind: z.enum(['video', 'link']),
  url: z.string(),
  title,
  takeaway: optionalText(160),
});

export const patchBodySchema = z
  .object({
    title: title.optional(),
    takeaway: optionalText(160),
    /** Move one place: the route swaps with the neighbour. */
    move: z.enum(['up', 'down']).optional(),
  })
  .refine((v) => v.title !== undefined || v.takeaway !== undefined || v.move !== undefined);

export const quoteBodySchema = z.object({
  quote: z.string().trim().min(1).max(400),
  name: optionalText(80),
  role: optionalText(80),
  company: optionalText(80),
});
