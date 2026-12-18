import { z } from 'zod';

/**
 * The card's fields and how they are cleaned. Kept free of the model SDK so the browser
 * can use it too (QR codes are cleaned the same way as a photographed card). PURE.
 */

export const outputSchema = z.object({
  name: z.string().max(120).nullable(),
  name_latin: z.string().max(120).nullable(),
  title: z.string().max(120).nullable(),
  company: z.string().max(160).nullable(),
  email: z.string().max(254).nullable(),
  phone: z.string().max(40).nullable(),
  website: z.string().max(200).nullable(),
});

export type CardFields = {
  name: string | null;
  /** The standard romanisation of a non-Latin printed name; null when the name is already Latin. */
  name_latin: string | null;
  title: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
};

export const NO_CARD: CardFields = {
  name: null,
  name_latin: null,
  title: null,
  company: null,
  email: null,
  phone: null,
  website: null,
};

function text(value: string | null, max: number): string | null {
  const v = value?.replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
}

const hasNonLatinLetter = (t: string) => /(?!\p{Script=Latin})\p{L}/u.test(t);

/**
 * One address, a dot in the domain, no spaces; Unicode allowed on both sides of the @, and
 * an xn-- ending. Takes a lower-cased, trimmed value. The one check the card reader and the
 * save schema share, so a card's address can always be saved. PURE.
 */
export function isPlausibleEmail(v: string): boolean {
  if (!v || v.length > 254 || /\s/.test(v)) return false;
  const parts = v.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts as [string, string];
  if (!local || local.length > 64 || !domain.includes('.')) return false;
  if (!/^[\p{L}\p{M}\p{N}._%+'-]+$/u.test(local)) return false;
  if (!/^[\p{L}\p{M}\p{N}.-]+\.(?:[\p{L}\p{M}]{2,}|xn--[a-z0-9-]+)$/u.test(domain)) return false;
  return !(/(^|\.)\.|\.\./.test(domain) || /^[-.]|[-.]$/.test(domain));
}

function cleanEmail(value: string | null): string | null {
  const v = text(value, 254)?.toLowerCase();
  return v && isPlausibleEmail(v) ? v : null;
}

/** Link shorteners and bare IP addresses are not a company's website. */
export function isBlockedHost(host: string): boolean {
  return host === 'lnkd.in' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/** A host as printed (Unicode allowed) that makes a real URL with a letters-only ending. */
export function cleanWebsite(value: string | null): string | null {
  const v = text(value, 200)
    ?.replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  if (!v) return null;
  const host = v.split(/[/?#]/)[0]!;
  if (!host.includes('.') || /[\s@:]|^[.-]|\.\./.test(host)) return null;
  if (isBlockedHost(host.replace(/^www\./, ''))) return null;
  try {
    const u = new URL(`https://${v}`);
    // The ending is checked on the punycode form, so 例え.jp and xn--r8jz45g.jp both pass.
    return /\.([a-z]{2,}|xn--[a-z0-9-]+)$/.test(u.hostname) ? v : null;
  } catch {
    return null;
  }
}

/** Any script's decimal digits (Arabic-Indic, Persian, Devanagari, fullwidth) as 0-9. */
export function asciiDigits(value: string): string {
  return value.replace(/\p{Nd}/gu, (d) => {
    let zero = d.codePointAt(0)!;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String((d.codePointAt(0)! - zero) % 10);
  });
}

/**
 * A LinkedIn profile screenshot: the card's fields plus the profile URL exactly as it is
 * visible in the screenshot (address bar or Contact info). Old card scans keep CardFields.
 */
export const profileOutputSchema = outputSchema.extend({
  linkedin: z.string().max(300).nullable(),
});

export type ProfileScanFields = CardFields & { linkedin: string | null };

export const NO_PROFILE: ProfileScanFields = { ...NO_CARD, linkedin: null };

/** A linkedin.com page is the person's profile, never their company website. */
export function isLinkedInWebsite(website: string | null): boolean {
  return !!website && /^(?:[^/?#]*\.)?linkedin\.com(?:[/?#]|$)/i.test(website);
}

/** Clean what the model returned. PURE; exported for tests. */
export function cleanCard(raw: z.infer<typeof outputSchema>): CardFields {
  const rawPhone = text(raw.phone, 40);
  const phone = rawPhone ? asciiDigits(rawPhone) : null;
  const name = text(raw.name, 120);
  const latin = text(raw.name_latin, 120);

  return {
    name,
    // Only a non-Latin name has a romanisation; a Latin name must not grow a second one.
    name_latin: name && latin && hasNonLatinLetter(name) && latin !== name ? latin : null,
    title: text(raw.title, 120),
    company: text(raw.company, 160),
    email: cleanEmail(raw.email),
    phone: phone && phone.replace(/\D/g, '').length >= 6 ? phone : null,
    website: cleanWebsite(raw.website),
  };
}
