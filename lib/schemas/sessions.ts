import { z } from 'zod';
import { CODE_ALPHABET, CODE_LENGTH } from '@/lib/domain/codes';
import { isPlausibleEmail } from '@/lib/capture/card-fields';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { domainFromWebsite } from '@/lib/enrich/domain';

/**
 * The boundary schemas for capture (spec §15.4).
 *
 * One schema per boundary, shared by the client, the server and the tests. These
 * are the shapes the offline outbox will replay in Phase 6, so the contract has
 * to be right before the outbox exists.
 */

const code = z
  .string()
  .trim()
  .toUpperCase()
  .length(CODE_LENGTH)
  .regex(new RegExp(`^[${CODE_ALPHABET}]+$`), 'not a valid card code');

// Only the server's first-tap paths may use the prospect registration marker.
const registeredBy = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => value !== 'prospect_tap');

/**
 * POST /api/sessions/register
 *
 * The session id is generated ON THE DEVICE. That is what makes an offline retry
 * safe: register_card returns the existing row when that id is already present,
 * so a duplicated outbox flush is harmless (§15.4, §17.1).
 */
export const registerRequestSchema = z.object({
  session_id: z.string().uuid(),
  code,
  event_id: z.string().uuid(),
  registered_by: registeredBy,
  /** The optional two-second anchor taken at the table (§10.3). */
  first_name: z.string().trim().max(80).optional(),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;

/**
 * POST /api/sessions/tap-register (operating model v2): the rep's first tap on an
 * unused card. No event and no name: the event is the one that is on, and the name
 * belongs to the details screen. The session id is still generated on the device,
 * so a double tap or a retry lands once.
 */
export const tapRegisterRequestSchema = z.object({
  session_id: z.string().uuid(),
  code,
  registered_by: registeredBy,
});

export type TapRegisterRequest = z.infer<typeof tapRegisterRequestSchema>;

/** POST /api/cards/lost: an unused card the rep has lost. */
export const lostCardSchema = z.object({ code });

/** Empty strings are what an untouched form field sends; treat them as absent. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .default(null);

const optionalEmail = z
  .string()
  .trim()
  .transform((value) => (value === '' ? null : value))
  .nullable()
  .default(null)
  .refine(
    (value) =>
      value === null ||
      (value.length <= 254 &&
        (z.string().email().safeParse(value).success || isPlausibleEmail(value.toLowerCase()))),
    {
      message: 'Enter a valid email address.',
    },
  );

/**
 * A link as a rep types it: "linkedin.com/in/someone" works as well as the full
 * address. Only http and https are kept, because the link is rendered as one.
 */
function withScheme(value: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
}

const optionalUrl = z
  .string()
  .trim()
  .transform((value) => (value === '' ? null : withScheme(value)))
  .nullable()
  .default(null)
  .refine(
    (value) => {
      if (value === null) return true;
      try {
        const url = new URL(value);
        return (
          (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')
        );
      } catch {
        return false;
      }
    },
    { message: 'Enter a link, like linkedin.com/in/their-name' },
  );

/** A LinkedIn profile: an https linkedin.com link (any subdomain) to /in/<someone>. Empty is allowed. */
const optionalLinkedin = optionalUrl
  .refine((value) => value === null || value.length <= 300, {
    message: 'That LinkedIn link is too long.',
  })
  .refine(
    (value) => {
      if (value === null) return true;
      return linkedinProfileHref(value) !== null;
    },
    { message: 'Enter their LinkedIn profile, like linkedin.com/in/their-name' },
  );

/**
 * The prospect's website as a rep types it: "abc.co.uk", "www.abc.co.uk" or a
 * full URL. Stored as the bare host, which is what the pipeline fetches.
 */
const optionalWebsite = z
  .string()
  .trim()
  .transform((value) => (value === '' ? null : value))
  .nullable()
  .default(null)
  .transform((value) => (value === null ? null : (domainFromWebsite(value) ?? value)))
  .refine((value) => value === null || domainFromWebsite(value) === value, {
    message: 'Enter their website, like abcservices.co.uk',
  });

/**
 * PATCH /api/sessions/[id] — phase two of capture (§10.2).
 *
 * Every field is optional because registration happens before the prospect
 * exists, and because a session can be reopened and edited at any time, before
 * or after the prospect taps. There is no "locked after save".
 */
export const sessionDetailsSchema = z.object({
  prospect_name: optionalText(120),
  prospect_company: optionalText(160),
  prospect_email: optionalEmail,
  prospect_phone: optionalText(40),
  /** Beats the email domain and any guess when deciding what to research. */
  prospect_website: optionalWebsite,
  linkedin_url: optionalLinkedin,
  niche: optionalText(80),
  /** Quick-select problems from the event's niche configuration (§3). */
  problems: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  custom_problems: optionalText(1000),
  /**
   * The free-text note — the most valuable field in the product and the one most
   * likely to cause a problem (§23.1). It is capped, never rendered to a
   * prospect, never quoted by the chatbot, and excluded from CSV export by
   * default. The UI carries the "business-relevant details only" hint.
   */
  memorable_info: optionalText(500),
});

export type SessionDetails = z.infer<typeof sessionDetailsSchema>;

/** The two fields whose rules tightened after rows were already saved. */
const STRICT_LINK_FIELDS = ['linkedin_url', 'prospect_website'] as const;
export type StoredLinks = { linkedin_url: string | null; prospect_website: string | null };

/** Every other rule as before; these two are only trimmed, so an old stored value can be read back. */
const legacySchema = sessionDetailsSchema.extend({
  linkedin_url: optionalText(2000),
  prospect_website: optionalText(200),
});

/** Did the strict schema fail only on the two tightened fields? Then a stored row may excuse it. */
export function failedOnlyOnLinks(issues: { path: PropertyKey[] }[]): boolean {
  return issues.every((i) => (STRICT_LINK_FIELDS as readonly PropertyKey[]).includes(i.path[0]!));
}

/**
 * A save sends every field, so an old row whose LinkedIn link or website would fail today's rules
 * must not block an unrelated edit. A value IDENTICAL to the stored one is accepted as it is
 * (grandfathered); a changed one still has to pass the strict rule. Returns null when the
 * body is not acceptable. PURE.
 */
export function grandfatherLinks(raw: unknown, stored: StoredLinks | null): SessionDetails | null {
  const strict = sessionDetailsSchema.safeParse(raw);
  if (strict.success) return strict.data;
  if (!stored || !failedOnlyOnLinks(strict.error.issues)) return null;
  const lenient = legacySchema.safeParse(raw);
  if (!lenient.success) return null;
  const data: Record<string, unknown> = { ...lenient.data };
  const failed = new Set(strict.error.issues.map((i) => i.path[0] as keyof StoredLinks));
  for (const field of failed) {
    if (lenient.data[field] !== (stored[field]?.trim() || null)) return null;
  }
  // A link that passed today's rules is stored in today's form (https added, host only).
  const input = raw as Record<string, unknown>;
  if (!failed.has('linkedin_url')) data.linkedin_url = optionalLinkedin.parse(input.linkedin_url);
  if (!failed.has('prospect_website'))
    data.prospect_website = optionalWebsite.parse(input.prospect_website);
  return data as SessionDetails;
}

/**
 * True when the rep has captured no way to reach this prospect if they never
 * tap. Drives the non-blocking save-time nudge, and the dashboard's no-channel
 * grouping (§19.3). The gap closes from both ends.
 */
export function hasNoFollowUpChannel(details: {
  linkedin_url: string | null;
  prospect_email: string | null;
}): boolean {
  return !details.linkedin_url && !details.prospect_email;
}

/** POST /api/cards/batch */
export const cardBatchSchema = z.object({
  size: z.number().int().min(1).max(500),
  label: z.string().trim().max(120).optional(),
});

/** POST /api/events */
export const eventSchema = z.object({
  name: z.string().trim().min(1).max(160),
  // Required: the morning-after email is timed from it. Cards are activated the
  // day before, so the registration date is not the event date.
  event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Pick the date of the event.' }),
  location: z.string().trim().max(160).optional(),
  /** A goal, not a limit: hand out more or fewer. Only shown as progress. */
  target_cards: z.number().int().min(1).max(10000).optional(),
  niches: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        problems: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
      }),
    )
    .max(20)
    .default([]),
});

export type EventInput = z.infer<typeof eventSchema>;

/** PUT /api/sessions/[id]/pitch — the rep's own edit of the pitch (§14.5). */
export const repPitchSchema = z.object({
  text: z.string().trim().min(1, 'The pitch cannot be empty.').max(4000),
});

/** POST /api/sessions/[id]/pitch/rating — thumbs up or down on the model's pitch. */
export const pitchRatingSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1)]),
  reason: z.string().trim().max(500).optional(),
});

/** POST /api/sessions/[id]/website — the rep confirms the suggested site. */
export const confirmWebsiteSchema = z.object({
  website: z
    .string()
    .trim()
    .transform((value) => domainFromWebsite(value))
    .refine((value): value is string => value !== null, { message: 'Not a valid website.' }),
});
