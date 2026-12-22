import { NetworkError } from '@/lib/http/client';
import type { LookupStatus } from '@/lib/search/types';

/**
 * What the lookup picker says and when it may search. PURE: the component only wires
 * these to the screen, so the wording and the "never while typing" rule are testable.
 */

/** Longest the rep waits for a search before being told to type it in. */
export const LOOKUP_TIMEOUT_MS = 10_000;
export const COMPANY_LOOKUP_TIMEOUT_MS = 30_000;

/**
 * The LinkedIn lookup runs two search waves server-side (up to about 24 s), so its client waits
 * a little longer than that; the website lookup has its own shorter deadline.
 */
export const LINKEDIN_LOOKUP_TIMEOUT_MS = 40_000;

/**
 * An answer arrives for a field that was empty when the search started but the rep has since
 * filled (typed it, or picked from the other source): showing candidates for it would only
 * invite overwriting what they just entered. PURE.
 */
export function resultsStillWanted(filledAtStart: boolean, filledNow: boolean): boolean {
  return filledAtStart || !filledNow;
}

export type LookupFailure = 'timeout' | 'rate_limited' | 'daily_limit' | 'unavailable' | 'offline';

/** Thrown by `withTimeout` when the search is too slow. */
export class LookupTimeoutError extends Error {
  constructor() {
    super('lookup_timeout');
    this.name = 'LookupTimeoutError';
  }
}

export function withTimeout<T>(work: Promise<T>, ms = LOOKUP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new LookupTimeoutError()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Separate server responses, connection failures and time limits. */
export function classifyFailure(caught: unknown, online = true): LookupFailure {
  if (caught instanceof LookupTimeoutError || (caught instanceof NetworkError && caught.timedOut))
    return 'timeout';
  const status = (caught as { status?: unknown } | null)?.status;
  const code = caught instanceof Error ? caught.message : '';
  if (status === 429 && code.startsWith('Daily limit')) return 'daily_limit';
  if (status === 429 || code === 'rate_limited') return 'rate_limited';
  return caught instanceof NetworkError || !online ? 'offline' : 'unavailable';
}

export function failureText(kind: LookupFailure): string {
  if (kind === 'offline') return 'No signal. Your details are kept.';
  if (kind === 'timeout') return 'Taking too long. Type it in, or try again.';
  if (kind === 'daily_limit')
    return 'Daily search limit reached. It resets at midnight UTC. Type it in.';
  if (kind === 'rate_limited') return 'Too many searches. Wait a minute or type it in.';
  return lookupMessage('down', '');
}

export function lookupMessage(
  status: LookupStatus,
  query: string,
  emptyMessage?: string,
  company = false,
): string {
  if (status === 'down')
    return 'Search is down. Your details are kept. Scan their QR or paste their link.';
  if (status === 'partial') {
    return company
      ? 'Search is only partly working. No website found yet.'
      : 'Search is only partly working. No profile found yet.';
  }
  return emptyMessage ?? emptyText(query);
}

export function emptyText(query: string): string {
  return query ? `Nothing found for ${query}. Type it in.` : 'Nothing found. Type it in.';
}

/**
 * Search once when the rep leaves a field, and only if what would be asked is new, usable and
 * still unfilled. A search still running for an OLDER question does not block a new one: the
 * picker drops the older answer, so skipping here would leave the rep with nothing.
 */
export function shouldSearchOnBlur(input: {
  enabled: boolean;
  filled: boolean;
  query: string;
  lastQuery: string | null;
}): boolean {
  return input.enabled && !input.filled && input.query !== input.lastQuery;
}

/** Plain-word badges for a LinkedIn candidate. */
export function profileBadge(isLikely: boolean, label: string): string | undefined {
  if (isLikely) return 'Best match';
  if (label === 'exact_match') return 'Same name, check it';
  if (label === 'ambiguous') return 'Maybe';
  if (label === 'namesake') return 'Different company';
  return undefined;
}

/** Names in these scripts are written without spaces, so one token is already a full name. */
const UNSPACED_NAME =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/**
 * Enough to look for someone's LinkedIn: a first and last name, a first name and the company,
 * or a single Han/Japanese/Korean/Thai token of 2+ characters (王小明). PURE.
 */
export function profileSearchable(name: string, company: string): boolean {
  const n = name.trim();
  return (
    /\S+\s+\S+/.test(n) ||
    (n.length >= 2 && company.trim().length >= 2) ||
    ([...n].length >= 2 && UNSPACED_NAME.test(n))
  );
}

export function profileSearchHint(name: unknown, company: unknown): string | undefined {
  if (
    typeof name === 'string' &&
    name.trim().length >= 2 &&
    !profileSearchable(name, typeof company === 'string' ? company : '')
  ) {
    return 'Add a company to search.';
  }
}
