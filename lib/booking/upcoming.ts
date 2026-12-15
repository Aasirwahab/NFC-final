/** A confirmed booking as the rep sees it on Today. PURE: no I/O. */
export type UpcomingBooking = {
  id: string;
  name: string | null;
  email: string | null;
  startsAt: string;
  sessionId: string | null;
};

type BookingRow = {
  id: string;
  session_id: string | null;
  prospect_name: string | null;
  prospect_email: string | null;
  starts_at: string | null;
  status: string;
};

/**
 * Confirmed bookings that have not started, soonest first. A booking with no linked
 * session has no owner in the schema, so only staff (`seeAllUnlinked`) see it.
 */
export function upcomingBookings(
  rows: BookingRow[],
  now: Date,
  opts: { seeAllUnlinked: boolean },
): UpcomingBooking[] {
  return rows
    .filter(
      (r) =>
        r.status === 'confirmed' &&
        r.starts_at !== null &&
        Date.parse(r.starts_at) >= now.getTime() &&
        (r.session_id !== null || opts.seeAllUnlinked),
    )
    .sort((a, b) => Date.parse(a.starts_at!) - Date.parse(b.starts_at!))
    .map((r) => ({
      id: r.id,
      name: r.prospect_name,
      email: r.prospect_email,
      startsAt: r.starts_at!,
      sessionId: r.session_id,
    }));
}

/** e.g. "Tue 8 Dec, 14:30 GMT" in the rep's own zone (UTC if it is missing or unknown). */
export function formatInZone(iso: string, timeZone: string | null | undefined): string {
  const make = (zone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = make(timeZone || 'UTC');
  } catch {
    formatter = make('UTC');
  }
  return formatter.format(new Date(iso));
}
