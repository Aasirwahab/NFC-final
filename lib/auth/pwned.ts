import 'server-only';
import { createHash } from 'node:crypto';
import { callFixedApi } from '@/lib/http/fixed-api';

/**
 * Leaked-password check (the free stand-in for Supabase's Pro-only setting).
 *
 * Asks Have I Been Pwned's range API, which only ever sees the first 5 hex
 * characters of the password's SHA-1 (k-anonymity): never the password, never
 * the full hash. Padding hides how many suffixes came back.
 *
 * Fails open: if the service is down or slow, the password is allowed, so an
 * outage never stops sign-ups or resets. Returns null in that case.
 */
export const PWNED_PASSWORD_MESSAGE =
  'This password has appeared in a data breach. Choose a different one.';

const TIMEOUT_MS = 3_000;

/** Fetches the "SUFFIX:COUNT" lines for one 5-character hash prefix. */
export type RangeLookup = (prefix: string) => Promise<string>;

const hibpRange: RangeLookup = async (prefix) =>
  (await callFixedApi({
    url: `https://api.pwnedpasswords.com/range/${prefix}`,
    headers: { 'Add-Padding': 'true' },
    timeoutMs: TIMEOUT_MS,
    responseType: 'text',
  })) as string;

export async function isPwnedPassword(
  password: string,
  lookup: RangeLookup = hibpRange,
): Promise<boolean | null> {
  const hash = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const suffix = hash.slice(5);
  try {
    const body = await lookup(hash.slice(0, 5));
    // Each line is "SUFFIX:COUNT"; padding lines have a count of 0.
    return body.split('\n').some((line) => {
      const [s, count] = line.trim().split(':');
      return s === suffix && Number(count) > 0;
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'pwned_check_unavailable',
        reason: err instanceof Error ? err.message : 'unknown',
      }),
    );
    return null;
  }
}
