/** The deadline applies only until the first scan binds the card. */
export const SCREEN_QR_LIFETIME_MS = 5 * 60 * 1000;

export function screenQrExpiresAt(issuedAt: string): number {
  return Date.parse(issuedAt) + SCREEN_QR_LIFETIME_MS;
}

/** What the rep's public page lacks, as booleans only. */
export type ProfileGaps = { photo: boolean; title: boolean; contact: boolean };
export type ScreenQr = {
  code: string;
  url: string;
  svg: string;
  expiresAt: string;
  gaps?: ProfileGaps;
};

/** One quiet line for a thin public page, naming at most two gaps; null when nothing is missing. */
export function thinPageNudge(gaps: ProfileGaps | undefined): string | null {
  const missing = [
    gaps?.photo ? 'a photo' : null,
    gaps?.title ? 'a job title' : null,
    gaps?.contact ? 'a booking link or phone' : null,
  ]
    .filter((item): item is string => item !== null)
    .slice(0, 2);
  return missing.length ? `Your page is thin. Add ${missing.join(' and ')} in Setup` : null;
}
export type ScreenQrStatus =
  { status: 'waiting' | 'expired' } | { status: 'scanned'; sessionId: string };
