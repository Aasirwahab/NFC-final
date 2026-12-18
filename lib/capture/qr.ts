import jsQR from 'jsqr';
import { cleanCard, type CardFields } from '@/lib/capture/card-fields';
import { profileUrl } from '@/lib/lookup/linkedin';

/**
 * What a QR code in a photo is worth to the form. The text inside is DATA from a stranger's
 * card: only https/http links and contact details are used, nothing is followed or opened
 * (a lnkd.in short link is kept as a link, never resolved), and contact fields go through the
 * same cleaning as a photographed card. PURE.
 */

export type QrResult =
  | { kind: 'linkedin'; url: string }
  | { kind: 'vcard'; card: CardFields; linkedin: string | null }
  | { kind: 'link'; url: string }
  | { kind: 'unknown' };

/** First QR code found in the pixels, normal then colour-inverted; null when none. */
export function decodeQr(image: {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}): string | null {
  const { data, width, height } = image;
  const found = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  return found?.data.trim() || null;
}

function webUrl(text: string): URL | null {
  try {
    const u = new URL(text);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.')
      ? u
      : null;
  } catch {
    return null;
  }
}

const unescapeValue = (v: string) => v.replace(/\\([,;:\\])/g, '$1').replace(/\\[nN]/g, ' ');

function contact(fields: {
  name?: string;
  title?: string;
  company?: string;
  email?: string;
  phone?: string;
  url?: string;
}): { card: CardFields; linkedin: string | null } {
  const site = fields.url ? webUrl(fields.url.trim()) : null;
  const linkedin = site ? profileUrl(site.href) : null;
  const card = cleanCard({
    name: fields.name ?? null,
    name_latin: null,
    title: fields.title ?? null,
    company: fields.company ?? null,
    email: fields.email?.replace(/^mailto:/i, '') ?? null,
    phone: fields.phone?.replace(/^tel:/i, '') ?? null,
    website: site && !linkedin ? site.hostname : null,
  });
  return { card, linkedin };
}

function parseVcard(text: string) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const got: Record<string, string> = {};
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).split(';')[0]!.replace(/^.*\./, '').toUpperCase();
    got[key] ??= unescapeValue(line.slice(i + 1).trim());
  }
  // N is Family;Given;Additional;Prefix;Suffix.
  const n = got.N?.split(';').map((s) => s.trim());
  return contact({
    name: got.FN || (n ? [n[1], n[0]].filter(Boolean).join(' ') : undefined),
    title: got.TITLE,
    company: got.ORG?.split(';')[0],
    email: got.EMAIL,
    phone: got.TEL,
    url: got.URL,
  });
}

function parseMecard(text: string) {
  const got: Record<string, string> = {};
  for (const part of text.slice('MECARD:'.length).split(/(?<!\\);/)) {
    const i = part.indexOf(':');
    if (i > 0) got[part.slice(0, i).toUpperCase()] ??= unescapeValue(part.slice(i + 1).trim());
  }
  // N is "Family,Given".
  const name = got.N?.split(',')
    .map((s) => s.trim())
    .reverse()
    .filter(Boolean)
    .join(' ');
  return contact({
    name,
    title: got.TITLE,
    company: got.ORG,
    email: got.EMAIL,
    phone: got.TEL,
    url: got.URL,
  });
}

/**
 * A LinkedIn profile link the rep pasted or typed after a scan found nothing. Accepts the
 * scheme-less forms people paste ("linkedin.com/in/sam-lee", "www.linkedin.com/in/…") and
 * returns the canonical profile URL, or null when it is not a person's profile. PURE; never
 * opens or resolves the link.
 */
export function linkedinFromPaste(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > 500 || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  const url = webUrl(withScheme);
  return url ? profileUrl(url.href) : null;
}

export function classifyQr(raw: string): QrResult {
  const text = raw.trim();
  if (!text || text.length > 4000) return { kind: 'unknown' };

  if (/^BEGIN:VCARD/i.test(text)) return { kind: 'vcard', ...parseVcard(text) };
  if (/^MECARD:/i.test(text)) return { kind: 'vcard', ...parseMecard(text) };

  const url = webUrl(text);
  if (!url) return { kind: 'unknown' };
  const linkedin = profileUrl(url.href);
  if (linkedin) return { kind: 'linkedin', url: linkedin };
  // A LinkedIn company page or post is not the person and not their website.
  if (/(^|\.)linkedin\.com$/i.test(url.hostname)) return { kind: 'unknown' };
  return { kind: 'link', url: url.href };
}
