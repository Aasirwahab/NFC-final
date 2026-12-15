const DAY = 60 * 60 * 24;

/** The prospect's own-browser proofs. All are scoped to one card's API path. */
export const PROSPECT_COOKIE_MAX_AGE = {
  /** The record is kept 12 months (privacy page); so is the way to remove it. */
  prospect_answers: 365 * DAY,
  prospect_visit: 365 * DAY,
  prospect_requests: 30 * DAY,
} as const;

type Jar = { set: (name: string, value: string, options: Record<string, unknown>) => unknown };

/** Sets one of the proof cookies at the card's API path (so /remove receives it too). */
export function setProspectCookie(
  jar: Jar,
  name: keyof typeof PROSPECT_COOKIE_MAX_AGE,
  value: string,
  code: string,
) {
  jar.set(name, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: `/api/landing/${code}`,
    maxAge: PROSPECT_COOKIE_MAX_AGE[name],
  });
  // A readable flag, no secret in it: the page cannot see the HttpOnly proof above, so it
  // uses this to skip mount calls that could only return "nothing here" (lib/browser/prospect-seen).
  jar.set(prospectSeenName(name), '1', {
    secure: true,
    sameSite: 'lax',
    path: `/c/${code}`,
    maxAge: PROSPECT_COOKIE_MAX_AGE[name],
  });
}

export const prospectSeenName = (name: string) => `${name}_seen`;
