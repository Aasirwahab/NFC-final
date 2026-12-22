import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { RepBack } from '../rep-header-actions';
import { getProfile, listEventCountSessions, listEvents } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { activeBoardEvent, boardDate } from '@/lib/rep/board';
import { eventCounts, eventPhase, formatEventDate } from '@/lib/rep/events';
import styles from '../signal.module.css';

export const metadata = { title: 'Events' };
export const dynamic = 'force-dynamic';

export default async function EventsPage() {
  const { userId } = await requireRep();
  const [events, sessions, profile] = await Promise.all([
    listEvents(userId),
    listEventCountSessions(userId),
    getProfile(userId),
  ]);
  const today = boardDate(new Date(), profile?.timezone ?? 'UTC');
  const activeId = activeBoardEvent(events, today)?.id;
  const grouped = Map.groupBy(sessions, (session) => session.event_id);

  return (
    <div className={styles.eventsScreen}>
      <header className={styles.eventsHeading}>
        <RepBack href="/dashboard" label="Today" />
        <h1>Events</h1>
        <Link href="/events/new" className={styles.roundPill}>
          + New
        </Link>
      </header>
      {events.length ? (
        <ul className={styles.workList}>
          {[...events]
            .sort((a, b) => Number(a.name === 'Unsorted') - Number(b.name === 'Unsorted'))
            .map((event) => {
              const counts = eventCounts(
                grouped.get(event.id) ?? [],
                profile?.review_before_live ?? false,
              );
              const tab =
                eventPhase(event.event_date, today) === 'Before' ||
                (!counts.met && activeId !== event.id)
                  ? 'prepare'
                  : 'live';
              return (
                <li key={event.id} className={styles.eventWorkCard}>
                  <Link href={`/events/${event.id}/results?tab=${tab}`} className={styles.workRow}>
                    <span>
                      <bdi>{event.name}</bdi>
                      {activeId === event.id ? ' · active' : ''}
                      <small>
                        {[
                          event.event_date ? formatEventDate(event.event_date) : null,
                          `${counts.met} met`,
                          `${counts.booked} booked`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              );
            })}
        </ul>
      ) : (
        <p className={styles.emptyWork}>No events yet.</p>
      )}
    </div>
  );
}
