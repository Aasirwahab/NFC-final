/**
 * One plain line for "About them" when there is a LinkedIn link but nothing to show.
 * `null` means show nothing (the rep removed it, or the status is not one we describe).
 */
export function profileStateText(status: string): string | null {
  switch (status) {
    case 'off':
      return 'Profile lookups are switched off, so nothing was fetched from their LinkedIn.';
    case 'not_matched':
      return 'We could not match a public profile to this lead.';
    case 'error':
      return 'The profile lookup failed. Wait a minute before retrying.';
    case 'skipped':
      return 'The profile lookup was skipped.';
    case 'none':
      return 'No profile lookup has run for this link yet.';
    default:
      return null;
  }
}
