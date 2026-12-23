'use client';

import { useState } from 'react';
import { tintOf } from '../../../tint';

/**
 * LinkedIn's member-photo CDN. Kept in step with TRUSTED_PHOTO_HOST in the Apify
 * provider (not imported: that module is server-side and has a fixed set of importers).
 */
const TRUSTED_PHOTO_HOST = /^media(-exp\d+)?\.licdn\.com$/i;

/** Re-check at render: only an https link on the trusted host, no credentials or port. */
export function isTrustedPhoto(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      TRUSTED_PHOTO_HOST.test(u.hostname)
    );
  } catch {
    return false;
  }
}

/** Up to two initials from the name; a neutral mark when there are none. */
export function initialsOf(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .map((part) => Array.from(part)[0] ?? '')
    .filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return '?';
  const pick = letters.length > 1 ? [letters[0], letters[letters.length - 1]] : [letters[0]];
  return pick.join('').toUpperCase();
}

/** Same size and shape as the photo, so the card does not jump when a link is dead. */
function PhotoFallback({ name }: { name: string }) {
  return (
    <span
      role="img"
      aria-label={`No photo available for ${name}`}
      title="Photo unavailable"
      data-photo-fallback=""
      data-tint={tintOf(name)}
      className="border-line text-ink-2 bg-surface flex size-12 shrink-0 items-center justify-center rounded-full border text-sm font-semibold select-none"
    >
      {initialsOf(name)}
    </span>
  );
}

/**
 * T-088: the LinkedIn photo, rep only. LinkedIn image links expire, so a failed load (or a
 * link that is not on the trusted host) shows an initials placeholder instead.
 */
export function LeadPhoto({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !isTrustedPhoto(url)) return <PhotoFallback name={name} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- remote, expiring URL; next/image would proxy and cache it
    <img
      src={url}
      alt={`LinkedIn photo of ${name}`}
      width={48}
      height={48}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-12 shrink-0 rounded-full object-cover"
    />
  );
}
