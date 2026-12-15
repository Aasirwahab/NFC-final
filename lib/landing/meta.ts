/**
 * Small captions for the top of the page. PURE: nothing here invents data. A missing
 * or unreadable value gives null and the caller shows nothing.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-03-12" (an events.event_date) -> "12 Mar": month by name, so 03.12 can never be misread. */
export function formatEventDate(value: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value?.trim() ?? '');
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(Number(m[1]), month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null; // e.g. 31 Feb
  return `${day} ${MONTHS[month - 1]}`;
}

/** An ISO instant -> "14:05" in the rep's time zone; UTC when the zone is missing or invalid. */
export function formatMetTime(
  iso: string | null | undefined,
  timeZone: string | null | undefined,
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const format = (zone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    }).format(date);
  try {
    return format(timeZone?.trim() || 'UTC');
  } catch {
    return format('UTC');
  }
}

const NAME_PARTICLES = new Set([
  'al',
  'bin',
  'da',
  'de',
  'del',
  'della',
  'di',
  'el',
  'ibn',
  'la',
  'le',
  'van',
  'von',
  'der',
  'den',
  'du',
  'dos',
  'das',
  'st',
  'ter',
  'ten',
]);

/**
 * What to call the prospect: the name as they entered it, never re-cased. A full name gives
 * its first word ("Tom Hargreaves" -> "Tom"); "Hargreaves, Tom" gives "Tom"; a name that
 * starts with a particle and has no given name ("van der Berg") is kept whole.
 */
export function greetingName(entered: string | null | undefined): string | null {
  const words = (entered ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const head = words[0] ?? '';
  if (head.endsWith(',') && words[1]) return words[1];
  if (words.length > 1 && NAME_PARTICLES.has(head.toLowerCase().replace(/\.$/, ''))) {
    return words.join(' ');
  }
  return head.replace(/[,;]+$/, '') || null;
}
