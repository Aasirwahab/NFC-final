import { z } from 'zod';
import { MAX_BOOKING_URL, parseBookingUrl } from '@/lib/booking/link';
import { ASCII_CONTROL } from '@/lib/domain/text';

const singleLine = z
  .string()
  .refine((value) => !ASCII_CONTROL.test(value), 'Remove control characters.');

export const blank = (max: number, schema = z.string()) =>
  schema
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .default(null);

/** An IANA zone name the runtime recognises, else UTC. Never trusts the client blindly. */
function knownTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    return 'UTC';
  }
}

// The rep's booking link, shown on every prospect page (§19.1).
export const bookingUrlSchema = blank(MAX_BOOKING_URL, singleLine).refine(
  (v) => v === null || parseBookingUrl(v) !== null,
  'Enter a full https link where people can book time with you, or leave it empty.',
);

export const profileSchema = z.object({
  full_name: singleLine.trim().min(2, 'Enter your name.').max(120),
  language: z.enum(['en-GB', 'en-US']).default('en-GB'),
  timezone: z
    .string()
    .trim()
    .max(64)
    .default('UTC')
    .transform((value) => knownTimezone(value || 'UTC')),
  title: blank(120, singleLine),
  bio: blank(600),
  linkedin_url: blank(300, singleLine),
  phone: blank(40, singleLine),
  booking_url: bookingUrlSchema,
  // On the vCard a prospect saves from the page. Optional, and deliberately not
  // the sign-in address, which is not the rep's to publish by default.
  contact_email: blank(254, singleLine).refine(
    (v) => v === null || z.string().email().safeParse(v).success,
    'Enter a valid email, or leave it blank.',
  ),
});
