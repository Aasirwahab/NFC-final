'use client';

// Leave the card document so sign-in and Capture get their own camera and mic policy.

import { usePathname } from 'next/navigation';

/**
 * "Handed out this card?" — for a rep whose session expired, tapping a blank card
 * at the booth. Signing in brings them straight back to the card to register it.
 *
 * Built from the URL alone, so it is identical for a real card and an unknown
 * code: the not-found page stays useless for enumeration (§22.2).
 */
export function RepSignInLink() {
  const pathname = usePathname();

  return (
    <a
      href={`/sign-in?next=${encodeURIComponent(pathname)}`}
      className="hover:text-ink-2 underline underline-offset-2"
    >
      Handed out this card? Sign in
    </a>
  );
}
