import { z } from 'zod';

export { normalisePhone } from './phone';
import { normalisePhone } from './phone';

export function normaliseProspectContact(
  value: string,
): { email: string | null; phone: string | null } | null {
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const email = value.trim().toLowerCase();
  if (email.length <= 254 && z.email().safeParse(email).success) {
    return { email, phone: null };
  }
  const phone = normalisePhone(value);
  return phone ? { email: null, phone } : null;
}

export const prospectAnswersSchema = z
  .object({
    contact: z
      .string()
      .trim()
      .max(254)
      .refine((value) => normaliseProspectContact(value) !== null),
    consent: z.literal(true),
    answers: z.record(z.string().max(33), z.string().max(300)),
  })
  .strict();
