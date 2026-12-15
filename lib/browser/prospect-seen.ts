import { prospectSeenName } from '@/lib/landing/cookies';

/**
 * Whether this browser was issued one of the card's proof cookies (HttpOnly, so unreadable
 * here). False means a mount read could only come back empty, so the page skips it. A proof
 * issued before this flag existed has none: that browser sees the empty state until it writes.
 */
export function hasProspectProof(...names: string[]): boolean {
  const wanted = names.map(prospectSeenName);
  return document.cookie.split(';').some((c) => wanted.includes(c.trim().split('=')[0] ?? ''));
}
