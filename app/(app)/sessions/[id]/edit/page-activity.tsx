import { serviceClient } from '@/lib/db/service';
import { signalLabels } from '@/lib/landing/signals';
import type { Row } from '@/lib/db/types';

type Activity = { type: string; occurred_at: string };
export function ActivityPanel({
  count,
  last,
  events,
  timezone,
}: {
  count: number;
  last: string | null;
  events: Activity[] | null;
  timezone: string;
}) {
  const format = (v: string) =>
    new Date(v).toLocaleString('en-GB', {
      timeZone: timezone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  const recent = events?.filter((e) => signalLabels.has(e.type)).slice(0, 8);
  const problem = recent?.find((e) =>
    ['page_booking_help', 'page_useful', 'page_unclear'].includes(e.type),
  )?.type;
  return (
    <details className="my-2 rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer py-2 font-medium">
        Page activity · {count} {count === 1 ? 'open' : 'opens'}
        {problem === 'page_booking_help'
          ? ' · Trouble booking'
          : problem === 'page_unclear'
            ? ' · Needs clarification'
            : ''}
      </summary>
      {last && <p>Last opened {format(last)}</p>}
      {recent?.length ? (
        <ul className="my-2 space-y-2">
          {recent.map((e, i) => (
            <li key={i}>
              {signalLabels.get(e.type)} · {format(e.occurred_at)}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {events
            ? 'No link clicks or feedback recorded.'
            : 'Activity unavailable. Refresh to retry.'}
        </p>
      )}
      <p className="mt-2 text-xs">
        Anyone with the link can open it. Clicks don’t confirm a booking or connection. Visible time
        is optional and doesn’t prove reading.
      </p>
    </details>
  );
}

export async function PageActivity({
  session,
  userId,
  timezone,
}: {
  session: Row<'sessions'>;
  userId: string;
  timezone: string;
}) {
  if (
    !session.card_id ||
    session.status !== 'active' ||
    session.erasure_requested_at ||
    session.user_id !== userId
  )
    return null;
  let events: Activity[] | null = null;
  try {
    const { data, error } = await serviceClient()
      .from('session_events')
      .select('type,occurred_at,sessions!inner(user_id)')
      .eq('session_id', session.id)
      .eq('sessions.user_id', userId)
      .eq('sessions.status', 'active')
      .is('sessions.erasure_requested_at', null)
      .in('type', [...signalLabels.keys()])
      .order('occurred_at', { ascending: false })
      .limit(8);
    if (!error) events = data;
  } catch {
    /* Never block the lead when activity is unavailable. */
  }
  return (
    <ActivityPanel
      count={session.view_count}
      last={session.last_viewed_at ?? session.first_viewed_at}
      events={events}
      timezone={timezone}
    />
  );
}
