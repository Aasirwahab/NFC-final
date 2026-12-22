import Link from 'next/link';
import { ArrowRight, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Avatar, buildLead } from '../lead-card';
import { RequestRefresh } from './request-refresh';
import { TodayTabs } from './today-tabs';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import { boardDateContext, boardTimestamp, peopleHref } from '@/lib/rep/board';
import { splitOpened, todayMode, todaySections, type DueFollowup } from '@/lib/rep/today';
import { recoveryAction, recoveryLeads } from '@/lib/rep/recovery';
import { peopleHref as peopleListHref } from '../people/next-contact';
import { PhoneDrafts } from './phone-drafts';
import { tabHref } from '@/lib/domain/lead-tabs';
import { composerChannelLabels, type ComposerChannel } from '@/lib/followup/composer';
import styles from '../signal.module.css';

type Lead = ReturnType<typeof buildLead>;

export function Today({
  owner,
  sessions,
  events,
  timezone,
  reviewBeforeLive,
  phoneOff = false,
  now,
  action,
  due = [],
  unopenedExtra,
}: {
  /** Composer reminders that are due (v0.4; empty when the composer is off). */
  due?: DueFollowup[];
  owner?: string;
  sessions: BoardSession[];
  events: EventSummary[];
  timezone: string;
  reviewBeforeLive: boolean;
  phoneOff?: boolean;
  now: Date;
  /** The round + in the header (when no event is live). */
  action?: ReactNode;
  /** Rendered at the bottom of the Not opened panel (or after the list when there are no tabs). */
  unopenedExtra?: ReactNode;
}) {
  const dateContext = boardDateContext(now, timezone);
  const zone = dateContext.timezone;
  const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(now)
    .replace(',', '');
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
  });
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short' });
  const context = {
    eventNames: new Map(events.map(({ id, name }) => [id, name])),
    timezone: zone,
    formatTimestamp: boardTimestamp(dateContext),
    reviewBeforeLive,
    phoneOff,
    now,
    compact: true,
  };
  const { mode, event } = todayMode(events, dateContext.today);
  const split = splitOpened(sessions.map((session) => buildLead(session, context)));
  const options = {
    mode,
    eventId: event?.id,
    now: now.getTime(),
    isToday: (lead: Lead) => localDay.format(lead.registeredAt) === dateContext.today,
  };
  const sections = todaySections(split.active, options);
  const unopenedSections = todaySections(split.unopened, options);
  const recovery = recoveryLeads(sessions);
  const metCount = sections.metCount + unopenedSections.metCount;

  const lists = (sections: ReturnType<typeof todaySections<Lead>>, isActive: boolean) => {
    const { replyNow, needsYou, justMet, thisWeek } = sections;
    return (
      <>
        {replyNow.length ? (
          <section id="reply-now" className={styles.leadGroup} aria-labelledby="today-reply-now">
            <SectionHead
              id="today-reply-now"
              title={`Reply now · ${replyNow.length}`}
              note="Asked for you"
              alert
            />
            {replyNow.map(({ id, card }, index) => (
              <div key={id} className={isActive && index === 0 ? styles.todayFirst : undefined}>
                {card}
              </div>
            ))}
          </section>
        ) : null}

        {needsYou.length ? (
          <section id="needs-you" className={styles.leadGroup} aria-labelledby="today-needs-you">
            <SectionHead id="today-needs-you" title={`Needs you · ${needsYou.length}`} />
            {needsYou.map(({ id, card }, index) => (
              <div
                key={id}
                className={
                  isActive && !replyNow.length && index === 0 ? styles.todayFirst : undefined
                }
              >
                {card}
              </div>
            ))}
          </section>
        ) : null}

        {isActive && due.length ? (
          <section id="follow-up-due" className={styles.leadGroup} aria-labelledby="today-due">
            <SectionHead
              id="today-due"
              title={`Follow up due · ${due.length}`}
              note="You asked to be reminded"
            />
            {due.map((item) => (
              <Link
                key={item.sessionId}
                href={`${tabHref(item.sessionId, 'follow')}&reminder=${item.versionId}`}
                className={`${styles.tile} flex min-h-11 flex-col items-start justify-center gap-1`}
              >
                <bdi dir="auto" className="min-w-0 wrap-anywhere">
                  {item.name}
                </bdi>
                <span className={`${styles.label} shrink-0`}>
                  {composerChannelLabels[item.channel as ComposerChannel] ?? item.channel} ·{' '}
                  {context.formatTimestamp(item.dueAt)}
                </span>
              </Link>
            ))}
          </section>
        ) : null}

        {isActive && sections.allClear && !due.length ? (
          <p className={`${styles.tile} ${styles.allClear}`}>
            <span className={styles.stripDotLive} aria-hidden="true" />
            Nobody is waiting on you.
          </p>
        ) : null}

        {mode === 'live' && justMet.total ? (
          <section className={styles.leadGroup} aria-labelledby="today-just-met">
            <SectionHead
              id="today-just-met"
              title={`Just met today · ${
                justMet.shown.length < justMet.total
                  ? `${justMet.shown.length} of ${justMet.total}`
                  : justMet.total
              }`}
            />
            <PersonRows leads={justMet.shown} when={(lead) => clock.format(lead.registeredAt)} />
          </section>
        ) : null}
        {mode === 'live' && event && metCount ? (
          <Link className={styles.seeAll} href={peopleHref(event.id)}>
            See all {metCount} in People <ArrowRight size={16} aria-hidden="true" />
          </Link>
        ) : null}

        {mode === 'quiet' && thisWeek.total ? (
          <section className={styles.leadGroup} aria-labelledby="today-this-week">
            <SectionHead id="today-this-week" title={`New this week · ${thisWeek.total}`} />
            <PersonRows
              leads={thisWeek.shown}
              when={(lead) => weekday.format(lead.registeredAt)}
              moreHref={thisWeek.total > thisWeek.shown.length ? peopleHref() : undefined}
            />
          </section>
        ) : null}
      </>
    );
  };

  return (
    <section className={`${styles.board} ${styles.todayBoard}`} aria-label="Today">
      <RequestRefresh requestIds={sessions.flatMap((s) => s.openRequestIds ?? [])} />
      <div className={styles.boardHeader}>
        <h1 className={styles.pageTitle}>Today</h1>
        <div className={styles.headerEnd}>
          <time className={styles.label} dateTime={now.toISOString()}>
            {date}
          </time>
          {action}
        </div>
      </div>

      {event ? (
        <div className={`${styles.tile} ${styles.eventStrip}`}>
          <span
            className={mode === 'live' ? styles.stripDotLive : styles.stripDot}
            aria-hidden="true"
          />
          <span className={styles.label}>
            <bdi>{event.name}</bdi> · {metCount} met
          </span>
          {mode === 'live' ? (
            <Link className={styles.label} href={`/events/${event.id}/results`}>
              Details <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ) : (
            <span className={styles.label}>Event over</span>
          )}
        </div>
      ) : null}

      {recovery.length ? (
        <section className={styles.leadGroup} aria-labelledby="today-no-contact">
          <SectionHead
            id="today-no-contact"
            title={`Needs a way to reach them · ${recovery.length}`}
          />
          {recovery.slice(0, 5).map((lead) => {
            const { label, target } = recoveryAction(lead.prospect_name, lead.prospect_company);
            const company = lead.prospect_company?.trim();
            return (
              <Link
                key={lead.id}
                href={tabHref(lead.id, 'details') + target}
                className={`${styles.tile} flex min-h-11 items-center justify-between gap-3`}
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    <bdi>{lead.prospect_name?.trim() || 'No name yet'}</bdi>
                  </span>
                  <span className="text-ink-2 block truncate text-sm">
                    {company ? (
                      <>
                        <bdi>{company}</bdi> ·{' '}
                      </>
                    ) : null}
                    <bdi>{context.eventNames.get(lead.event_id) ?? 'No event'}</bdi> ·{' '}
                    <time dateTime={lead.registered_at}>
                      {context.formatTimestamp(Date.parse(lead.registered_at))}
                    </time>
                  </span>
                </span>
                <span className="text-accent max-w-28 flex-none text-right text-sm">{label}</span>
              </Link>
            );
          })}
          <Link className={styles.seeAll} href={peopleListHref({ chip: 'all', noContact: true })}>
            See all <span className="sr-only">people with no contact</span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      ) : null}
      {owner && sessions.length ? (
        <PhoneDrafts
          key={owner}
          leads={sessions.map(({ id, prospect_name }) => ({ id, name: prospect_name }))}
        />
      ) : null}

      {split.unopened.length ? (
        <TodayTabs
          activeCount={split.active.length}
          unopenedCount={split.unopened.length}
          active={lists(sections, true)}
          unopened={
            <>
              {lists(unopenedSections, false)}
              {unopenedExtra}
            </>
          }
        />
      ) : (
        <>
          {lists(sections, true)}
          {unopenedExtra}
        </>
      )}
    </section>
  );
}

function SectionHead({
  id,
  title,
  note,
  alert = false,
}: {
  id: string;
  title: string;
  note?: string;
  alert?: boolean;
}) {
  return (
    <div className={styles.sectionHead}>
      <h2 id={id} className={styles.label}>
        {alert ? <span className={styles.queueDot} aria-hidden="true" /> : null}
        {title}
      </h2>
      {note ? <p className={styles.label}>{note}</p> : null}
    </div>
  );
}

function PersonRows({
  leads,
  when,
  moreHref,
}: {
  leads: Lead[];
  when: (lead: Lead) => string;
  moreHref?: string;
}) {
  return (
    <ul className={`${styles.tile} ${styles.personRows}`}>
      {leads.map((lead) => (
        <li key={lead.id} className={styles.personRow}>
          <Avatar initials={lead.initials} />
          <div className="min-w-0">
            <p className={`font-semibold ${styles.personName}`}>
              <Link className={styles.openLead} href={`/sessions/${lead.id}/edit`}>
                <bdi>{lead.name}</bdi>
              </Link>
            </p>
            {lead.company ? (
              <p className={styles.personCompany}>
                <bdi>{lead.company}</bdi>
              </p>
            ) : null}
          </div>
          <div className={styles.personMeta}>
            <time className={styles.label} dateTime={new Date(lead.registeredAt).toISOString()}>
              {when(lead)}
            </time>
            <p className={styles.label}>{lead.status}</p>
          </div>
        </li>
      ))}
      {moreHref ? (
        <li className={styles.rowLinkItem}>
          <Link className={styles.rowLink} href={moreHref}>
            <span>All people</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </li>
      ) : null}
    </ul>
  );
}
