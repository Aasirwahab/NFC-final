import { z } from 'zod';
import { normaliseProspectContact } from './prospect-answers';

/** Bumped whenever the consent line shown beside the form changes. */
export const CARD_LEAD_CONSENT_VERSION = 'card-lead-2026-12-04';

const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_NOT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

export const cardLeadSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().min(3).max(254),
    phone: z.string().trim().max(40).optional(),
    company: z.string().trim().max(100).optional(),
    note: z.string().trim().max(300).optional(),
    consent: z.literal(true),
    /** Honeypot: hidden from people, so only a script fills it. */
    hp: z.string().max(200).optional(),
  })
  .strict();

export type CardLead = {
  name: string;
  email: string;
  phone: string | null;
  company: string | null;
  note: string | null;
};

/** Validated, normalised values ready to store, or null. Email is required; phone is any 7-15 digit number. */
export function normaliseCardLead(input: unknown): CardLead | null {
  const parsed = cardLeadSchema.safeParse(input);
  if (!parsed.success) return null;
  const { name, email, phone, company, note, hp } = parsed.data;
  if (hp) return null;
  if (CONTROL.test(name) || CONTROL.test(email) || (company && CONTROL.test(company))) return null;
  if (note && CONTROL_NOT_NEWLINE.test(note)) return null;
  const mail = normaliseProspectContact(email)?.email;
  if (!mail) return null;
  let mobile: string | null = null;
  if (phone) {
    mobile = normaliseProspectContact(phone)?.phone ?? null;
    if (!mobile) return null;
  }
  return {
    name,
    email: mail,
    phone: mobile,
    company: company || null,
    note: note || null,
  };
}
