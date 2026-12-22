import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { FollowupCard } from '@/components/followup-card';
import { ShowQr } from '@/components/show-qr';
import { buildLead, LeadCard, needsLeadAction } from '../lead-card';
import { DotNumber } from '../events/event-detail';
import { SetupButton } from '../rep-header-actions';
import { RequestRefresh } from './request-refresh';
import { TodayTabs } from './today-tabs';
import type { BoardSession, EventSummary, FollowupItem } from '@/lib/db/rep';
import { boardDateContext, boardTimestamp, peopleHref } from '@/lib/rep/board';
import {
  splitOpened,
  todayMode,
  todayQueue,
  todaySections,
  todayWorkOrder,
  THIS_WEEK_LIMIT,
  type DueFollowup,
} from '@/lib/rep/today';
import { needsContact, recoveryAction } from '@/lib/rep/recovery';
import { peopleHref as peopleListHref } from '../people/next-contact';
import { PhoneDrafts } from './phone-drafts';
import { EventSheet } from './event-sheet';
import { tabHref } from '@/lib/domain/lead-tabs';
import { composerChannelLabels, type ComposerChannel } from '@/lib/followup/composer';
import styles from '../signal.module.css';

type Lead = ReturnType<typeof buildLead>;

const reminderHref = (item: DueFollowup) =>
  `${tabHref(item.sessionId, 'follow')}&reminder=${item.versionId}`;
const reminderChannel = (item: DueFollowup) =>
  composerChannelLabels[item.channel as ComposerChannel] ?? item.channel;

function contactAction(lead: BoardSession) {
  const { label, target } = recoveryAction(lead.prospect_name, lead.prospect_company);
  const short =
    target === '&recovery=linkedin'
      ? 'Find LinkedIn'
      : target === '#company'
        ? 'Add company'
        : 'Add contact';
  return { href: tabHref(lead.id, 'details') + target, label: short, accessibleLabel: label };
}

export function Today({
  owner,
  sessions,
  events,
  timezone,
  reviewBeforeLive,
  phoneOff = false,
  now,
  setupWarnings,
  due = [],
  unopenedExtra,
  followups = [],
}: {
  due?: DueFollowup[];
  owner?: string;
  sessions: BoardSession[];
  events: EventSummary[];
  timezone: string;
  reviewBeforeLive: boolean;
  phoneOff?: boolean;
  now: Date;
  setupWarnings?: string[];
  unopenedExtra?: ReactNode;
  followups?: FollowupItem[];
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
  const context = {
    eventNames: new Map(events.map(({ id, name }) => [id, name])),
    timezone: zone,
    formatTimestamp: boardTimestamp(dateContext),
    reviewBeforeLive,
    phoneOff,
    now,
  };
  const { mode, event } = todayMode(events, dateContext.today);
  const leads = sessions.map((session) => ({
    ...buildLead(session, context),
    dropped: session.followup_outcome === 'dropped',
  }));
  const companies = new Map(sessions.map((lead) => [lead.id, lead.prospect_company?.trim()]));
  const recoveryActions = new Map(
    leads
      .filter(({ cardProps }) => needsContact(cardProps.session))
      .map(({ id, cardProps }) => [id, contactAction(cardProps.session)]),
  );
  const dropped = new Set(leads.filter((lead) => lead.dropped).map((lead) => lead.id));
  const eligibleDue = due.filter(({ sessionId }) => !dropped.has(sessionId));
  const split = splitOpened(leads);
  const options = {
    mode,
    eventId: event?.id,
    now: now.getTime(),
    isToday: (lead: Lead) =>
      Number.isFinite(lead.registeredAt) &&
      localDay.format(lead.registeredAt) === dateContext.today,
  };
  const all = todaySections(leads, options);
  const recovery = leads
    .filter(({ cardProps }) => needsContact(cardProps.session))
    .sort(todayWorkOrder);
  const queue = todayQueue({
    reply: all.replyNow,
    due: eligibleDue.map(({ sessionId }) => ({ id: sessionId })),
    needs: all.needsYou,
    recovery,
  });
  const next = leads.find(({ id }) => id === queue.next?.id);
  const nextReminder =
    queue.next?.reason === 'due'
      ? eligibleDue.find(({ sessionId }) => sessionId === next?.id)
      : undefined;
  const nextRecovery = recovery.find(({ id }) => id === next?.id)?.cardProps.session;
  const metCount = event ? all.metCount : leads.filter(options.isToday).length;
  const inQueue = (id: string, reason: NonNullable<typeof queue.next>['reason']) =>
    id !== next?.id && queue.assigned.get(id) === reason;
  const replyNow = all.replyNow.filter(({ id }) => inQueue(id, 'reply'));
  const dueByLead = Map.groupBy(eligibleDue, (item) => item.sessionId);
  const otherDue = [...dueByLead].filter(([id]) => inQueue(id, 'due'));
  const otherRecovery = recovery.filter(({ id }) => inQueue(id, 'recovery'));
  const needs = all.needsYou.filter(({ id }) => inQueue(id, 'needs'));
  const recent = (tabLeads: Lead[]) =>
    todaySections(
      tabLeads.filter(({ id }) => !queue.assigned.has(id)),
      options,
    );
  const phoneLeads = owner
    ? sessions.map(({ id, prospect_name }) => ({ id, name: prospect_name }))
    : [];
  const phoneByLead = new Map(phoneLeads.map((lead) => [lead.id, lead]));
  const followupByLead = new Map(followups.map((item) => [item.sessionId, item]));
  const supplements = (id: string) => {
    const phone = phoneByLead.get(id);
    const followup = followupByLead.get(id);
    if (!phone && !followup) return null;
    return (
      <>
        {phone ? <PhoneDrafts key={owner} leads={[phone]} inline /> : null}
        {followup ? (
          <details className={styles.inlineFollowup}>
            <summary>Unopened card draft</summary>
            <FollowupCard item={followup} showName={false} />
          </details>
        ) : null}
      </>
    );
  };

  const moreThisWeek = (tabLeads: Lead[]) =>
    mode === 'quiet' && todaySections(tabLeads, options).thisWeek.total > THIS_WEEK_LIMIT;
  const active = recent(split.active);
  const unopened = recent(split.unopened);
  const activeNeeds = needs.filter(({ opened, asked }) => opened || asked);
  const unopenedNeeds = needs.filter(({ opened, asked }) => !opened && !asked);
  const reminderLinks = (id: string, skip?: DueFollowup) =>
    dueByLead
      .get(id)
      ?.filter((item) => item !== skip)
      .map((item) => (
        <Link key={item.versionId} href={reminderHref(item)}>
          Follow up due · {reminderChannel(item)} · {context.formatTimestamp(item.dueAt)}
        </Link>
      ));

  const needsList = (needsYou: Lead[]) =>
    needsYou.length ? (
      <section id="needs-you" className={styles.leadGroup} aria-labelledby="today-needs-you">
        <SectionHead id="today-needs-you" title={`Needs notes · ${needsYou.length}`} />
        {previewRows(
          needsYou.map((lead) => (
            <LeadCard
              key={lead.id}
              {...lead.cardProps}
              variant="needs"
              extra={supplements(lead.id)}
            />
          )),
          'people who need notes',
        )}
      </section>
    ) : null;

  const recentList = ({ justMet, thisWeek }: typeof active, moreThisWeek: boolean) => (
    <>
      {mode === 'live' && event && (justMet.total || metCount) ? (
        <section className={styles.leadGroup} aria-label="Just met">
          {justMet.total ? (
            <>
              <SectionHead id="today-just-met" title={`Just met · ${justMet.total}`} />
              <PersonRows extra={supplements} leads={justMet.shown} />
            </>
          ) : null}
          <SeeAll href={peopleHref(event.id)} count={metCount} scope="People at this event" />
        </section>
      ) : null}
      {mode === 'quiet' && (thisWeek.total || moreThisWeek) ? (
        <section className={styles.leadGroup} aria-label="New this week">
          {thisWeek.total ? (
            <>
              <SectionHead id="today-this-week" title={`New this week · ${thisWeek.total}`} />
              <PersonRows extra={supplements} leads={thisWeek.shown} />
            </>
          ) : null}
          {thisWeek.total > thisWeek.shown.length || moreThisWeek ? (
            <SeeAll href={peopleHref()} count={thisWeek.total || leads.length} scope="People" />
          ) : null}
        </section>
      ) : null}
    </>
  );

  const sharedQueue = (
    <>
      {otherRecovery.length ? (
        <section className={styles.leadGroup} aria-labelledby="today-no-contact">
          <SectionHead id="today-no-contact" title={`Can’t reach yet · ${otherRecovery.length}`} />
          {otherRecovery.slice(0, 3).map(({ cardProps: { session: lead } }) => {
            const { label, href, accessibleLabel } = contactAction(lead);
            const company = lead.prospect_company?.trim();
            return (
              <div key={lead.id} className={`${styles.todayRow} ${styles.recoveryRow}`}>
                <span className="min-w-0">
                  <strong className="block truncate">
                    <bdi>{lead.prospect_name?.trim() || 'No name yet'}</bdi>
                  </strong>
                  {company ? (
                    <span className="text-ink-2 block truncate text-sm">
                      <bdi>{company}</bdi>
                    </span>
                  ) : null}
                </span>
                <Link href={href} aria-label={accessibleLabel} className={styles.recoveryAction}>
                  {label}
                </Link>
                <div className={styles.todayRowExtras}>{supplements(lead.id)}</div>
              </div>
            );
          })}
          <SeeAll
            href={peopleListHref({ chip: 'all', noContact: true })}
            count={recovery.length}
            scope="people with no contact"
          />
        </section>
      ) : null}
    </>
  );

  function remainingDrafts(tab: typeof active, tabNeeds: Lead[], includeUnopened: boolean) {
    const visible = new Set([
      next?.id,
      ...replyNow.map(({ id }) => id),
      ...otherDue.map(([id]) => id),
      ...otherRecovery.slice(0, 3).map(({ id }) => id),
      ...tabNeeds.map(({ id }) => id),
      ...tab.justMet.shown.map(({ id }) => id),
      ...tab.thisWeek.shown.map(({ id }) => id),
    ]);
    const local = phoneLeads.filter(({ id }) => !visible.has(id));
    const unopenedDrafts = includeUnopened
      ? followups.filter(({ sessionId }) => !visible.has(sessionId))
      : [];
    return (
      <>
        {local.length ? <PhoneDrafts key={owner} leads={local} /> : null}
        {unopenedDrafts.length ? (
          <section className={styles.todayCard}>
            <h2 className="font-semibold">Unopened cards · {unopenedDrafts.length}</h2>
            <p className="text-ink-3">
              Follow-up drafts for cards that haven&rsquo;t been opened after a day.
            </p>
            {unopenedDrafts.map((item) => (
              <FollowupCard key={item.sessionId} item={item} />
            ))}
          </section>
        ) : null}
      </>
    );
  }

  return (
    <section className={`${styles.board} ${styles.todayBoard}`} aria-label="Today">
      <RequestRefresh requestIds={sessions.flatMap((s) => s.openRequestIds ?? [])} />
      <header className={styles.todayHeader}>
        <div className="min-w-0">
          <EventSheet
            current={event && { id: event.id, name: event.name }}
            others={events
              .filter(({ id }) => id !== event?.id)
              .map(({ id, name }) => ({ id, name }))}
            live={event?.event_date === dateContext.today}
            over={mode === 'over'}
          />
          <h1 className={styles.pageTitle}>Today</h1>
        </div>
        <div className={styles.todayTools}>
          <SetupButton warnings={setupWarnings} />
          <ShowQr label="My QR" iconClassName={styles.roundControl} />
        </div>
      </header>

      <div className={styles.score}>
        {queue.count ? (
          <span className={styles.scoreWaiting}>
            <span aria-hidden="true">
              <DotNumber value={queue.count} minimumDigits={1} />
            </span>
            <span>
              <span className="sr-only">{queue.count} </span>waiting on you
            </span>
          </span>
        ) : (
          <span>All clear</span>
        )}
        <span className={styles.label}>{metCount} met</span>
        {!event ? (
          <time className={styles.scoreDate} dateTime={now.toISOString()}>
            {date}
          </time>
        ) : null}
      </div>

      {next ? (
        <LeadCard
          key={next.id}
          {...next.cardProps}
          hero={{
            name:
              queue.next?.reason === 'recovery' &&
              !nextRecovery?.problems.some((problem) => problem.trim()) &&
              !nextRecovery?.custom_problems?.trim()
                ? nextRecovery?.prospect_name?.trim() || 'No name yet'
                : undefined,
            reason: nextReminder
              ? 'Reminder due'
              : queue.next?.reason === 'reply'
                ? 'Reply to them'
                : queue.next?.reason === 'needs'
                  ? 'Add what you talked about'
                  : 'No way to reach them',
            action: nextReminder
              ? { href: reminderHref(nextReminder), label: 'Open reminder' }
              : queue.next?.reason === 'recovery' && nextRecovery
                ? contactAction(nextRecovery)
                : queue.next?.reason === 'reply' && !next.asked
                  ? { href: tabHref(next.id, 'follow'), label: 'Open follow-up' }
                  : undefined,
            extra: (
              <div className={styles.nextUpExtras}>
                {reminderLinks(next.id, nextReminder)}
                {nextRecovery && queue.next?.reason !== 'recovery' ? (
                  <Link href={contactAction(nextRecovery).href}>
                    {contactAction(nextRecovery).label}
                  </Link>
                ) : null}
                {queue.next?.reason === 'due' && next.group === 'needs-you' ? (
                  <Link href={tabHref(next.id, 'details')}>{needsLeadAction(next.status)}</Link>
                ) : null}
                {supplements(next.id)}
              </div>
            ),
          }}
        />
      ) : null}

      {replyNow.length ? (
        <section id="reply-now" className={styles.leadGroup} aria-labelledby="today-reply-now">
          <SectionHead id="today-reply-now" title={`Reply now · ${replyNow.length}`} alert />
          {previewRows(
            replyNow.map((lead) => (
              <LeadCard
                key={lead.id}
                {...lead.cardProps}
                variant="reply"
                extra={
                  <>
                    {reminderLinks(lead.id)}
                    {supplements(lead.id)}
                    {needsContact(lead.cardProps.session) ? (
                      <Link href={contactAction(lead.cardProps.session).href}>
                        {contactAction(lead.cardProps.session).label}
                      </Link>
                    ) : null}
                  </>
                }
              />
            )),
            'people waiting for a reply',
          )}
        </section>
      ) : null}
      {otherDue.length ? (
        <section id="follow-up-due" className={styles.leadGroup} aria-labelledby="today-due">
          <SectionHead id="today-due" title={`Reminders · ${otherDue.length}`} />
          {previewRows(
            otherDue.map(([id, [item, ...extra]]) => {
              const contact = recoveryActions.get(id);
              return (
                <div key={id} className={styles.todayRow}>
                  <span className={styles.todayIdentity}>
                    <strong>
                      <bdi>{item!.name}</bdi>
                    </strong>
                    {companies.get(id) ? (
                      <span>
                        <bdi>{companies.get(id)}</bdi>
                      </span>
                    ) : null}
                  </span>
                  <Link
                    className={styles.todayRowAction}
                    href={reminderHref(item!)}
                    aria-label={`Open ${reminderChannel(item!)} reminder for ${item!.name}, due ${context.formatTimestamp(item!.dueAt)}`}
                  >
                    Open reminder
                  </Link>
                  <div className={styles.todayRowExtras}>
                    {extra.length ? reminderLinks(id, item) : null}
                    {supplements(id)}
                    {contact ? <Link href={contact.href}>{contact.label}</Link> : null}
                  </div>
                </div>
              );
            }),
            'reminders',
          )}
        </section>
      ) : null}

      {split.unopened.length ? (
        <TodayTabs
          activeCount={split.active.length}
          unopenedCount={split.unopened.length}
          shared={sharedQueue}
          activeNeeds={needsList(activeNeeds)}
          unopenedNeeds={needsList(unopenedNeeds)}
          active={
            <>
              {recentList(active, moreThisWeek(split.active))}
              {remainingDrafts(active, activeNeeds, false)}
            </>
          }
          unopened={
            <>
              {recentList(unopened, moreThisWeek(split.unopened))}
              {remainingDrafts(unopened, unopenedNeeds, true)}
              {unopenedExtra}
            </>
          }
        />
      ) : (
        <>
          {needsList(activeNeeds)}
          {sharedQueue}
          {recentList(active, moreThisWeek(split.active))}
          {remainingDrafts(active, activeNeeds, true)}
          {unopenedExtra}
        </>
      )}
    </section>
  );
}

function previewRows(rows: ReactNode[], scope: string) {
  return (
    <>
      {rows.slice(0, 3)}
      {rows.length > 3 ? (
        <details className={styles.todayMore}>
          <summary className={styles.seeAll} aria-label={`See all ${rows.length} ${scope}`}>
            See all · {rows.length}
          </summary>
          {rows.slice(3)}
        </details>
      ) : null}
    </>
  );
}

function SeeAll({
  href,
  scope,
  count,
}: {
  href: ReturnType<typeof peopleHref>;
  scope: string;
  count: number;
}) {
  return (
    <Link href={href} aria-label={`See all ${count} ${scope}`} className={styles.seeAll}>
      See all · {count} <ArrowRight size={16} aria-hidden="true" />
    </Link>
  );
}

function SectionHead({ id, title, alert = false }: { id: string; title: string; alert?: boolean }) {
  return (
    <div className={styles.sectionHead}>
      <h2 id={id} className={styles.label}>
        {alert ? <span className={styles.queueDot} aria-hidden="true" /> : null}
        {title}
      </h2>
    </div>
  );
}

function PersonRows({ leads, extra }: { leads: Lead[]; extra: (id: string) => ReactNode }) {
  return (
    <ul className={`${styles.tile} ${styles.personRows}`}>
      {leads.map((lead) => (
        <li key={lead.id} className={styles.personRow}>
          <div className="min-w-0">
            <p className={`font-semibold ${styles.personName}`}>
              <Link className={styles.openLead} href={`/sessions/${lead.id}/edit`}>
                <bdi>{lead.name}</bdi>
              </Link>
            </p>
            {lead.cardProps.session.prospect_company?.trim() ? (
              <p className={styles.personCompany}>
                <bdi>{lead.cardProps.session.prospect_company.trim()}</bdi>
              </p>
            ) : null}
          </div>
          <div className={styles.todayRowExtras}>{extra(lead.id)}</div>
        </li>
      ))}
    </ul>
  );
}
