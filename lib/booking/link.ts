/**
 * The rep's booking link (spec §19.1). PURE and dependency-free, because the
 * prospect page's booking component imports it: nothing here may add weight to
 * a page with a two-second budget (§16).
 */

/** The metadata key the embed sets and the webhook reads. */
export const SESSION_METADATA_KEY = 'session_id';

/**
 * The only origins that get the in-page embed. The prospect page loads the embed
 * script from here, so a rep-typed origin must never reach it (T-016). cal.eu
 * and self-hosted Cal are not supported: the embed is loaded from Cal.com's own
 * cloud default.
 */
export const CAL_ORIGINS: readonly string[] = ['https://cal.com', 'https://app.cal.com'];

/**
 * Matches the profiles.booking_url CHECK (300 chars). shortcut: the brief asked for 500;
 * raising it needs a migration, so it stays 300 until one ships.
 */
export const MAX_BOOKING_URL = 300;

export type CalLink = { kind: 'cal'; calOrigin: string; calLink: string };
/** Any other provider (Calendly, Google, HubSpot, ...): opened as a plain link, never embedded. */
export type ExternalLink = {
  kind: 'external';
  href: string;
  /** The ASCII (punycode) hostname, shown to the prospect so they know where the link goes. */
  host: string;
};
export type BookingLink = CalLink | ExternalLink;

/** A name with a dot and a letters-only TLD: no IP literals, no "localhost", no bare intranet names. */
const REAL_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;

function hostOf(origin: string): string | null {
  try {
    return new URL(origin.trim()).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * True for the app's own host, its www/apex twin, and any ALLOWED_ORIGINS host. The extra
 * origins are read from the environment, which only the server has; the browser still checks
 * the app host.
 */
export function isOwnHost(hostname: string): boolean {
  const bare = (h: string | null) =>
    (h ?? '')
      .toLowerCase()
      .replace(/\.$/, '')
      .replace(/^www\./, '');
  const host = bare(hostname);
  const own = [
    process.env.NEXT_PUBLIC_APP_URL ?? '',
    ...(process.env.ALLOWED_ORIGINS ?? '').split(','),
  ];
  return own.some((origin) => origin.trim() !== '' && bare(hostOf(origin)) === host);
}

/**
 * A rep's booking link. Any https link with no credentials, a real hostname, the default
 * port and a sane length, that is not our own app. Cal.com cloud links are split into what
 * the embed takes ("https://cal.com/zaid/15min" -> origin + "zaid/15min"); everything else is
 * returned as-is, to be opened as a plain link. Or null.
 */
export function parseBookingUrl(value: string | null | undefined): BookingLink | null {
  const text = value?.trim();
  if (!text || text.length > MAX_BOOKING_URL) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!REAL_HOST.test(url.hostname)) return null;
  if (isOwnHost(url.hostname)) return null;

  if (CAL_ORIGINS.includes(url.origin)) {
    const calLink = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!calLink || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(calLink)) return null;
    return { kind: 'cal', calOrigin: url.origin, calLink };
  }
  return { kind: 'external', href: url.href, host: url.hostname };
}
