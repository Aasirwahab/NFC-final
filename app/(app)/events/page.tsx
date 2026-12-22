import { RepBack } from '../rep-header-actions';
import Link from 'next/link';
import { ChevronRight, Plus } from 'lucide-react';
import { buttonStyles } from '@/components/ui/button';
import { getProfile, listEventCountSessions, listEvents } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { activeBoardEvent, boardDate } from '@/lib/rep/board';
import { eventCounts, eventPhase, formatEventDate } from '@/lib/rep/events';
import { EventCounts, EventPhaseBar } from './event-summary';
import { LeadAttention } from '../lead-attention';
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
  const grouped = new Map<string, typeof sessions>();
  for (const session of sessions) {
    const group = grouped.get(session.event_id) ?? [];
    group.push(session);
    grouped.set(session.event_id, group);
  }

  return (
    <div className={styles.signalScreen}>
      <header className={`${styles.rowBetween} flex-wrap`}>
        <div className={styles.headingStart}>
          <RepBack href="/dashboard" label="Today" />
          <h1 className={styles.screenTitle}>Events</h1>
        </div>
        <Link href="/events/new" className={`${buttonStyles({ size: 'md' })} ${styles.buttonCaps}`}>
          <Plus size={20} aria-hidden="true" /> New event
        </Link>
      </header>
      {events.length === 0 ? (
        <div className={styles.tile}>
          <p className="font-semibold">No events yet</p>
          <p className="text-ink-3">
            Create an event to group leads and set up the problems you pick during capture.
          </p>
        </div>
      ) : (
        <ul className="grid gap-2">
          {[...events]
            .sort((a, b) => Number(a.name === 'Unsorted') - Number(b.name === 'Unsorted'))
            .map((event) => {
              const counts = eventCounts(
                grouped.get(event.id) ?? [],
                profile?.review_before_live ?? false,
              );
              const phase = eventPhase(event.event_date, today);
              return (
                <li key={event.id} className={`${styles.tile} ${styles.eventCard}`}>
                  <div className={styles.rowBetween}>
                    <h2 className="min-w-0 text-xl font-semibold">
                      <Link href={`/events/${event.id}/results`} className={styles.eventTitle}>
                        <bdi>{event.name}</bdi>
                        <ChevronRight size={18} aria-hidden="true" />
                      </Link>
                    </h2>
                    {activeId === event.id ? (
                      <span className={styles.activeEvent}>Active</span>
                    ) : null}
                  </div>
                  <p className="text-ink-3">
                    {event.name === 'Unsorted'
                      ? 'Leads with no event'
                      : event.event_date
                        ? `${formatEventDate(event.event_date)}${event.location ? ` · ${event.location}` : ''}`
                        : event.location || formatEventDate(event.event_date)}
                  </p>
                  <EventPhaseBar phase={phase} />
                  <EventCounts counts={counts} />
                  <LeadAttention eventId={event.id} counts={counts.attention} />
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}
