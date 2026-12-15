import type { CardFields } from '@/lib/capture/card-fields';

/**
 * Cards against what the rep already typed. A scan never overwrites typing: an empty
 * field is filled, an equal one is ticked, a different one is put to the rep as a
 * question ("The card says X, you typed Y"). PURE.
 */

export type ReconciledField = 'name' | 'company' | 'email' | 'phone' | 'website' | 'linkedin';
/** What a scan can fill: the card's fields, plus a LinkedIn link when a QR code gave one. */
export type ScanFields = CardFields & { linkedin?: string | null };
export type FormValues = Record<Exclude<ReconciledField, 'linkedin'>, string> & {
  linkedin?: string;
};
/** `from`: where the differing value came from; absent means the scanned card. */
export type CardConflict = {
  field: ReconciledField;
  typed: string;
  card: string;
  from?: 'linkedin';
};
export type Reconciled = {
  fill: Partial<FormValues>;
  matched: ReconciledField[];
  conflicts: CardConflict[];
};

const FIELDS: ReconciledField[] = ['name', 'company', 'email', 'phone', 'website', 'linkedin'];

// Accents are dropped from LATIN letters only (José = Jose); other scripts keep their marks
// (Алёна is not Алена, अमित is not अमीत).
const fold = (t: string) =>
  t
    .normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .toLowerCase();

const LEGAL_SUFFIX = /\s(ltd|limited|llp|llc|inc|plc|corp|co)$/;

const INTERNATIONAL = /^\s*(\+|00)/;

/** A phone number's digits, the "(0)" trunk digit dropped, and a leading 00 read as +. */
function phoneDigits(v: string): string {
  const digits = v.replace(/\(0\)/g, '').replace(/\D/g, '');
  return INTERNATIONAL.test(v) && !v.trim().startsWith('+') ? digits.slice(2) : digits;
}

/** The form of a value used only to ask "is this the same thing?". */
export function comparable(field: ReconciledField, value: string): string {
  const v = value.trim();
  switch (field) {
    case 'email':
      return v.toLowerCase();
    case 'phone': {
      return phoneDigits(v).slice(-10); // 07… and +44 7… are the same number; 020… and 030… are not
    }
    case 'linkedin':
      return v
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^[a-z]{2,3}\.(?=linkedin\.com)/, 'www.')
        .replace(/^linkedin\.com/, 'www.linkedin.com')
        .replace(/[?#].*$/, '')
        .replace(/\/+$/, '');
    case 'website':
      return v
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .replace(/[/?#].*$/, '');
    case 'company':
      return fold(v)
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(LEGAL_SUFFIX, '');
    default:
      return fold(v)
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
  }
}

/**
 * Are these two values the same thing? Two phone numbers that both carry an international
 * prefix (+ or 00) are compared in full, so +49 30 123456 is not +33 30 123456. Otherwise the
 * last 10 digits decide, so 07… and +44 7… still match. No libphonenumber. PURE.
 */
export function sameValue(field: ReconciledField, a: string, b: string): boolean {
  const ca = comparable(field, a);
  if (ca === '' || ca !== comparable(field, b)) return false;
  if (field === 'phone' && INTERNATIONAL.test(a) && INTERNATIONAL.test(b)) {
    return phoneDigits(a) === phoneDigits(b);
  }
  return true;
}

export function reconcileCard(current: FormValues, card: ScanFields): Reconciled {
  const out: Reconciled = { fill: {}, matched: [], conflicts: [] };
  for (const field of FIELDS) {
    const fromCard = card[field]?.trim();
    if (!fromCard) continue;
    const typed = (current[field] ?? '').trim();
    if (!typed) out.fill[field] = fromCard;
    else if (sameValue(field, typed, fromCard)) out.matched.push(field);
    else out.conflicts.push({ field, typed, card: fromCard });
  }
  return out;
}

/**
 * The scanned job title has no column of its own, so it rides in "memorable info" (saved
 * with the lead, shown to the rep). Added once; never duplicated; kept within the 500 limit.
 */
export function withJobTitle(memorable: string, title: string | null): string {
  const t = title?.trim();
  if (!t || fold(memorable).includes(fold(t))) return memorable;
  const next = memorable.trim() ? `${memorable.trim()}\nJob title: ${t}` : `Job title: ${t}`;
  return next.length <= 500 ? next : memorable;
}

/**
 * A pasted link in a text box: LinkedIn profile or website. Only an obvious link counts
 * (a scheme, www., or a LinkedIn path), so a company called "Booking.com" typed as text stays text.
 */
export function classifyLink(text: string): { kind: 'linkedin' | 'website'; value: string } | null {
  const t = text.trim();
  if (!t || /\s/.test(t) || t.includes('@')) return null;
  const hasScheme = /^https?:\/\//i.test(t);
  const www = /^www\./i.test(t);
  const linkedin = /(^|\/\/|\.)linkedin\.com\/in\/[^/?#\s]+/i.test(t);
  if (!hasScheme && !www && !linkedin) return null;
  try {
    const u = new URL(hasScheme ? t : `https://${t}`);
    if (!u.hostname.includes('.')) return null;
    if (/(^|\.)linkedin\.com$/i.test(u.hostname)) {
      const m = u.pathname.match(/^\/in\/([^/?#]+)/i);
      return m ? { kind: 'linkedin', value: `https://www.linkedin.com/in/${m[1]}` } : null;
    }
    return { kind: 'website', value: u.hostname.replace(/^www\./i, '') };
  } catch {
    return null;
  }
}

/**
 * The romanised form of a scanned name belongs to the card's name only. It is returned when the
 * name now in the form IS the card's name (filled by the scan, or taken from a "the card says
 * something different" question), and never for a name the rep typed instead. PURE.
 */
export function latinNameFor(
  nameInForm: string,
  card: { name: string | null; name_latin: string | null },
): { forName: string; alt: string } | null {
  const now = nameInForm.trim();
  if (!card.name_latin || !card.name || now !== card.name.trim()) return null;
  return { forName: now, alt: card.name_latin };
}

/**
 * Is a LinkedIn lookup's answer still wanted? Only while the form's LinkedIn field still holds
 * the link that was looked up (the rep may have changed or cleared it meanwhile). PURE.
 */
export function linkedinAnswerStillWanted(asked: string, inField: string): boolean {
  const now = classifyLink(inField);
  return now?.kind === 'linkedin' && sameValue('linkedin', now.value, asked);
}
