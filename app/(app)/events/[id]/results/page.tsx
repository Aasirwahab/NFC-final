import { ScreenHeader } from '../../../screen-header';
import { PageSlide } from '../../../page-slide';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Download } from 'lucide-react';
import { requireRep } from '@/lib/db/server';
import {
  getEvent,
  getProfile,
  listEventDetailSessions,
  listPlaybookProblems,
  listSessions,
} from '@/lib/db/rep';
import { resultsForEvent } from '@/lib/db/results';
import { teamEventState } from '@/lib/db/team';
import { boardDateContext, boardLeadState, peopleHref } from '@/lib/rep/board';
import { eventCounts, eventPhase, formatEventDate } from '@/lib/rep/events';
import {
  chartFoot,
  dayHourSlots,
  eventFunnel,
  funnelNotes,
  todaySlots,
} from '@/lib/rep/event-detail';
import { DockActions } from '../../../dock-actions';
import { newestLeadsFirst } from '@/lib/rep/people';
import { leadLabel } from '@/lib/domain/lead-label';
import { printedCode } from '@/lib/cards/issue-batch';
import { tabHref } from '@/lib/domain/lead-tabs';
import { chipProblemsForAll, parseNicheList } from '@/lib/capture/chips';
import { isUuid } from '@/lib/domain/ids';
import { DotNumber, FunnelBars, HourlyDots } from '../../event-detail';
import { PilotResults } from '../../pilot-results';
import { LeadAttention } from '../../../lead-attention';
import { TeamShare } from '../../team-share';
import styles from '../../../signal.module.css';

export const metadata = { title: 'Event' };
export const dynamic = 'force-dynamic';

const tabs = ['prepare', 'live', 'results'] as const;

export default async function EventDetailPage({
  params,
  searchParams,
}: PageProps<'/events/[id]/results'>) {
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { tab, share } = await searchParams;
  const phase = tab === 'prepare' || tab === 'live' ? tab : 'results';
  const [event, profile, team] = await Promise.all([
    getEvent(rep.userId, id),
    getProfile(rep.userId),
    // Null for anyone not on a team. A failed read hides the team parts, never the rep's own event.
    teamEventState(rep.userId, id).catch(() => null),
  ]);
  if (!event) notFound();

  const review = profile?.review_before_live ?? false;
  const content =
    phase === 'prepare' ? (
      <Prepare event={event} />
    ) : phase === 'live' ? (
      await Live({ owner: rep.userId, event, review })
    ) : (
      await Results({ owner: rep.userId, id, timezone: profile?.timezone ?? 'UTC', review })
    );

  return (
    <PageSlide>
      <div className={styles.eventsScreen}>
        <ScreenHeader
          back={{ href: '/events', label: 'Events' }}
          title={<bdi>{event.name}</bdi>}
          meta={[event.event_date && formatEventDate(event.event_date), event.location]
            .filter(Boolean)
            .join(' · ')}
          action={
            <Link href="/events/new" className={styles.roundPill} transitionTypes={['nav-forward']}>
              <Plus size={16} aria-hidden="true" /> New
            </Link>
          }
        />
        <nav className={styles.eventSwitch} aria-label="Event">
          {tabs.map((key) => (
            <Link
              key={key}
              aria-current={phase === key ? 'page' : undefined}
              href={`/events/${id}/results?tab=${key}`}
            >
              {key[0]!.toUpperCase() + key.slice(1)}
            </Link>
          ))}
          {team?.role === 'manager' && team.teamEventId ? (
            <Link href={`/events/team/${team.teamEventId}`}>Team</Link>
          ) : null}
        </nav>
        {team && phase !== 'live' ? (
          <TeamShare id={id} state={team} failed={share === 'failed'} />
        ) : null}
        {content}
      </div>
    </PageSlide>
  );
}

function Prepare({ event }: { event: NonNullable<Awaited<ReturnType<typeof getEvent>>> }) {
  return (
    <>
      <dl className={`${styles.workCard} ${styles.eventPreparation}`} aria-label="Event details">
        <div>
          <dt>Date</dt>
          <dd>{formatEventDate(event.event_date)}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd>
            <bdi>{event.location || 'Not set'}</bdi>
          </dd>
        </div>
        <div>
          <dt>Cards you aim to hand out</dt>
          <dd>{event.target_cards ?? 'Not set'}</dd>
        </div>
      </dl>
      {event.niches.length ? (
        <>
          <h2 className={styles.label}>Who you expect, and their problems</h2>
          {event.niches.map((niche, index) => (
            <dl className={`${styles.workCard} ${styles.eventPreparation}`} key={index}>
              <div>
                <dt>Niche</dt>
                <dd>
                  <bdi>{niche.name}</bdi>
                </dd>
              </div>
              {niche.problems.length ? (
                <div>
                  <dt>Problems they raise</dt>
                  <dd className={styles.readOnlyValue}>
                    <ul>
                      {niche.problems.map((problem, i) => (
                        <li key={i}>
                          <bdi>{problem}</bdi>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
              ) : null}
            </dl>
          ))}
        </>
      ) : null}
    </>
  );
}

async function Live({
  owner,
  event,
  review,
}: {
  owner: string;
  event: NonNullable<Awaited<ReturnType<typeof getEvent>>>;
  review: boolean;
}) {
  const [sessions, ownTopics] = await Promise.all([
    listSessions(owner, { eventId: event.id, board: true }),
    listPlaybookProblems(owner),
  ]);
  const topics = chipProblemsForAll(event.niches, parseNicheList(null, event.niches), ownTopics);
  const people = newestLeadsFirst(
    sessions.map((session) => ({
      id: session.id,
      registeredAt: Date.parse(session.registered_at),
      name: leadLabel(session),
      company: session.prospect_company?.trim(),
      card: session.cards?.code,
      state: boardLeadState(session, review),
      request: Boolean(session.openRequest),
      dropped: session.followup_outcome === 'dropped',
      topic: session.problems.find((problem) => problem.trim()) || session.custom_problems,
    })),
  );
  const cards = people.filter((person) => person.card).length;
  const toSend = people.filter(
    ({ state, dropped }) => !state.sent && !state.booked && !state.metInPerson && !dropped,
  ).length;
  return (
    <>
      <DockActions key={event.id} eventId={event.id} topics={topics} label="Capture someone" />
      {people.length || cards ? (
        <dl className={`${styles.workCard} ${styles.workStats}`}>
          {[
            ['Met', people.length],
            ['To send', toSend],
            ['Booked', people.filter(({ state }) => state.booked).length],
            ['Cards', event.target_cards ? `${cards}/${event.target_cards}` : cards],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className={styles.workCard}>
        {people.length ? (
          <ul>
            {people.map((person) => (
              <li key={person.id}>
                <Link href={tabHref(person.id, 'follow')} className={styles.workRow}>
                  <span>
                    <bdi>{person.name}</bdi>
                    {person.card || person.company || person.topic ? (
                      <small>
                        <bdi>
                          {[
                            person.card && `Card ${printedCode(person.card)}`,
                            person.topic || (person.company !== person.name && person.company),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </bdi>
                      </small>
                    ) : null}
                  </span>
                  <small>
                    {person.request
                      ? 'Reply'
                      : person.state.booked
                        ? 'Booked'
                        : person.state.sent
                          ? 'Sent'
                          : person.dropped
                            ? 'Closed'
                            : person.state.metInPerson
                              ? 'Met'
                              : 'To send'}
                  </small>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.emptyWork}>Nobody saved yet.</p>
        )}
      </div>
    </>
  );
}

async function Results({
  owner,
  id,
  timezone: storedZone,
  review,
}: {
  owner: string;
  id: string;
  timezone: string;
  review: boolean;
}) {
  const [loaded, board, sessions] = await Promise.all([
    resultsForEvent(owner, id),
    listSessions(owner, { eventId: id, board: true }),
    listEventDetailSessions(owner, id),
  ]);
  if (!loaded) notFound();
  const { event, results } = loaded;
  const now = new Date();
  const { today, timezone } = boardDateContext(now, storedZone);
  const isToday = eventPhase(event.event_date, today) === 'Live';
  const funnel = eventFunnel(sessions, review);
  const { attention } = eventCounts(sessions, review);
  const registered = sessions.map((session) => session.registered_at);
  const slots = isToday
    ? todaySlots(registered, timezone, today, now)
    : dayHourSlots(registered, timezone);
  const shown = isToday ? slots.reduce((sum, slot) => sum + slot.count, 0) : funnel.met;
  const notes = funnelNotes(funnel);
  const sent = board.filter((session) => session.followup_sent_at).length;

  return (
    <>
      {funnel.met ? (
        <dl className={`${styles.workCard} ${styles.workStats}`}>
          {Object.entries({
            Met: funnel.met,
            Opened: funnel.viewed,
            Sent: sent,
            Booked: funnel.booked,
          }).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <PilotResults results={results} />
      <details className={styles.folded}>
        <summary>Hourly chart and funnel</summary>
        <div className={styles.foldedBody}>
          <section className={`${styles.tile} ${styles.hero}`} aria-labelledby="people-met">
            <h2 id="people-met" className={styles.label}>
              {isToday ? 'Today · People met' : 'People met'}
            </h2>
            <div className={styles.heroCount}>
              <DotNumber value={shown} />
            </div>
            <HourlyDots slots={slots} />
            <p className={`${styles.label} ${styles.tileFoot}`}>{chartFoot(slots, isToday)}</p>
          </section>

          <section className={`${styles.tile} ${styles.funnel}`} aria-labelledby="funnel">
            <div className={styles.tileHead}>
              <h2 id="funnel" className={styles.label}>
                Funnel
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
        </div>
      </details>

      <LeadAttention eventId={id} counts={attention} />

      <div className={styles.detailBottom}>
        <div className={styles.detailActions}>
          <Link href={peopleHref(id)}>View leads</Link>
          <a href={`/api/events/${id}/export`} data-primary="true">
            <Download size={20} aria-hidden="true" /> Export CSV
          </a>
        </div>
      </div>
    </>
  );
}
