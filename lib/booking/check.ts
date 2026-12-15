import 'server-only';
import { isOwnHost } from '@/lib/booking/link';
import { safeFetch, SafeFetchError, type SafeFetchResult } from '@/lib/http/safe-fetch';

export type BookingCheck = 'ok' | 'missing' | 'own' | 'unknown';

/**
 * Does the rep's booking link open a calendar? Checked when Setup saves it, so a
 * typo never reaches a prospect as a broken "Pick a time". A 404 or 410 means the
 * calendar does not exist; any other failure (timeout, network) is 'unknown' and
 * does not block saving. 'own' means it ends up on this app.
 */
export async function checkBookingLink(
  url: string,
  fetcher: (url: string) => Promise<Pick<SafeFetchResult, 'status'> & { url?: string }> = (u) =>
    safeFetch(u, { timeoutMs: 5_000, maxBytes: 200_000, refuseHost: isOwnHost }),
): Promise<BookingCheck> {
  try {
    const { status, url: final } = await fetcher(url);
    // A link that redirects back to this app is not a booking page.
    if (final && isOwnHost(new URL(final).hostname)) return 'own';
    if (status === 404 || status === 410) return 'missing';
    return status >= 200 && status < 400 ? 'ok' : 'unknown';
  } catch (error) {
    // Some hop in the redirect chain, not only the last, was this app.
    if (error instanceof SafeFetchError && error.reason === 'refused_host') return 'own';
    return 'unknown';
  }
}
