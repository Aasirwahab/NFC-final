import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft, Download } from 'lucide-react';
import { requireRep } from '@/lib/db/server';
import { getProfile, listEventDetailSessions, listEvents } from '@/lib/db/rep';
import { resultsForEvent } from '@/lib/db/results';
import { activeBoardEvent, boardDateContext, peopleHref } from '@/lib/rep/board';
import { eventCounts, eventPhase, formatEventDate } from '@/lib/rep/events';
import {
  chartFoot,
  dayHourSlots,
  eventFunnel,
  funnelNotes,
  todaySlots,
} from '@/lib/rep/event-detail';
import { isUuid } from '@/lib/domain/ids';
import { DotNumber, FunnelBars, HourlyDots } from '../../event-detail';
import { PilotResults } from '../../pilot-results';
import { LeadAttention } from '../../../lead-attention';
import styles from '../../../signal.module.css';

export const metadata = { title: 'Event' };
export const dynamic = 'force-dynamic';

/**
 * One event in people: met, page live, viewed, booked, what still needs fixing, and the leads
 * as a CSV. Everything is counted from the leads themselves, by the same rules as each lead's
 * progress bar.
 */
export default async function EventDetailPage({ params }: PageProps<'/events/[id]/results'>) {
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const [loaded, events, profile, sessions] = await Promise.all([
    resultsForEvent(rep.userId, id),
    listEvents(rep.userId),
    getProfile(rep.userId),
    listEventDetailSessions(rep.userId, id),
  ]);
  if (!loaded) notFound();
  const { event, results } = loaded;

  const now = new Date();
  // One normalized timezone (an invalid stored one falls back to UTC) for every read below.
  const { today, timezone } = boardDateContext(now, profile?.timezone ?? 'UTC');
  const live = activeBoardEvent(events, today)?.id === id;
  const isToday = eventPhase(event.event_date, today) === 'Live';
  const review = profile?.review_before_live ?? false;
  const funnel = eventFunnel(sessions, review);
  const { attention } = eventCounts(sessions, review);
  const registered = sessions.map((session) => session.registered_at);
  const slots = isToday
    ? todaySlots(registered, timezone, today, now)
    : dayHourSlots(registered, timezone);
  const shown = isToday ? slots.reduce((sum, slot) => sum + slot.count, 0) : funnel.met;
  const notes = funnelNotes(funnel);

  return (
    <div className={styles.signalScreen}>
      <header className={styles.detailHeader}>
        <Link href="/events" className={styles.cardControl} aria-label="Events">
          <ChevronLeft size={20} aria-hidden="true" />
        </Link>
        <div className="min-w-0">
          <h1 className={styles.screenTitle}>
            <bdi>{event.name}</bdi>
          </h1>
          {live || !event.event_date ? null : (
            <p className={styles.label}>{formatEventDate(event.event_date)}</p>
          )}
        </div>
        {live ? (
          <span className={styles.activeEvent}>
            <span className={styles.stripDotLive} aria-hidden="true" /> Live
          </span>
        ) : null}
      </header>

      <section className={`${styles.tile} ${styles.hero}`} aria-labelledby="people-met">
        <h2 id="people-met" className={styles.label}>
          {isToday ? '01 Today · People met' : '01 People met'}
        </h2>
        {live ? <span className={styles.liveDot} role="img" aria-label="Event live" /> : null}
        <div className={styles.heroCount}>
          <DotNumber value={shown} />
        </div>
        <HourlyDots slots={slots} />
        <p className={`${styles.label} ${styles.tileFoot}`}>{chartFoot(slots, isToday)}</p>
      </section>

      <section className={`${styles.tile} ${styles.funnel}`} aria-labelledby="funnel">
        <div className={styles.tileHead}>
          <h2 id="funnel" className={styles.label}>
            02 Funnel
          </h2>
        </div>
        <FunnelBars
          steps={[
            { label: 'Met', value: funnel.met },
            { label: 'Live', value: funnel.live },
            { label: 'Viewed', value: funnel.viewed },
            { label: 'Booked', value: funnel.booked, booked: true },
          ]}
        />
        {notes.map((note) => (
          <p key={note} className={`${styles.tileFoot} ${styles.funnelNote}`}>
            {note}
          </p>
        ))}
      </section>

      <LeadAttention eventId={id} counts={attention} />

      <div className={styles.detailBottom}>
        <div className={styles.detailActions}>
          <Link href={peopleHref(id)}>View leads</Link>
          <a href={`/api/events/${id}/export`} data-primary="true">
            <Download size={18} aria-hidden="true" /> Export CSV
          </a>
        </div>
        <PilotResults results={results} />
      </div>
    </div>
  );
}
