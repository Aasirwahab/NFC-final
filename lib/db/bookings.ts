import 'server-only';
import { upcomingBookings, type UpcomingBooking } from '@/lib/booking/upcoming';
import { readMany } from './read';
import { serviceClient } from './service';

const COLUMNS = 'id, session_id, prospect_name, prospect_email, starts_at, status';

/**
 * Upcoming Cal.com bookings for a rep: only those linked to their own sessions. A
 * booking with no session has no owner in the schema, so only staff see those
 * (matching by email could show one rep another rep's booking).
 */
export async function listUpcomingBookings(
  userId: string,
  seeAllUnlinked = false,
): Promise<UpcomingBooking[]> {
  const db = serviceClient();
  const now = new Date();
  const since = now.toISOString();

  const [linked, unlinked] = await Promise.all([
    db
      .from('bookings')
      .select(`${COLUMNS}, sessions!inner(user_id)`)
      .eq('sessions.user_id', userId)
      .is('sessions.erasure_requested_at', null)
      .eq('status', 'confirmed')
      .gte('starts_at', since)
      .limit(100),
    seeAllUnlinked
      ? db
          .from('bookings')
          .select(COLUMNS)
          .is('session_id', null)
          .eq('status', 'confirmed')
          .gte('starts_at', since)
          .limit(100)
      : Promise.resolve({ data: [], error: null }),
  ]);

  return upcomingBookings(
    [...readMany('linked bookings', linked), ...readMany('unlinked bookings', unlinked)],
    now,
    { seeAllUnlinked },
  );
}
