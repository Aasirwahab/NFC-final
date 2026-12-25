import { manualFollowupLabel, needCopy } from '@/lib/autopilot/copy';
import type { NeedItem } from '@/lib/autopilot/view';
import type { BatchItem } from '@/lib/autopilot/batch';
import { BatchReview } from '../autopilot/batch-review';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Bell, Pencil, Phone, Search } from 'lucide-react';
import { FollowupCard } from '@/components/followup-card';
import { ShowQr } from '@/components/show-qr';
import { buildLead, needsLeadAction } from '../lead-card';
import { LiveCount } from './live-count';
import { SetupButton } from '../rep-header-actions';
import { RequestRefresh } from './request-refresh';
import { TodayTabs } from './today-tabs';
import type { BoardSession, EventSummary, FollowupItem } from '@/lib/db/rep';
import { askActionLabel, boardDateContext, boardTimestamp, relativeTime } from '@/lib/rep/board';
import {
  openedNotBooked,
  cameBackToPage,
  todayMode,
  todayQueue,
  todaySections,
  todayWorkOrder,
  type DueFollowup,
  type QueueReason,
} from '@/lib/rep/today';
import { needsContact, recoveryAction } from '@/lib/rep/recovery';
import { PhoneDrafts } from './phone-drafts';
import { EventSheet } from './event-sheet';
import { tabHref } from '@/lib/domain/lead-tabs';
import { phoneHref } from '@/lib/landing/contact-links';
import { composerChannelLabels, type ComposerChannel } from '@/lib/followup/composer';
import styles from '../signal.module.css';

type Lead = ReturnType<typeof buildLead>;
type Row = { lead: Lead; href: string; description: string; end: string; action: string };

const reminderHref = (item: DueFollowup) =>
  `${tabHref(item.sessionId, 'follow')}&reminder=${item.versionId}`;

function rowFor(
  lead: Lead,
  reason: QueueReason | undefined,
  reminder: DueFollowup | undefined,
  autopilotNeed?: Pick<NeedItem, 'reason' | 'manualChannel'>,
) {
  const { session, ask, now } = lead.cardProps;
  const age = relativeTime(session.registered_at, now).replace(/ ago$/, '');
  const row: Row = {
    lead,
    href: tabHref(lead.id, 'follow'),
    description: lead.status,
    end: age,
    action: 'Open lead',
  };
  if (reason === 'callback') {
    row.description = 'Asked you to get back to them';
    row.action = 'Open follow-up';
  } else if (reason === 'reply') {
    const channel = ask?.channel;
    row.description = channel
      ? `Asked for ${{ call: 'a call', email: 'an email', text: 'a text', linkedin: 'LinkedIn', whatsapp: 'WhatsApp' }[channel]}`
      : 'Reply to them';
    row.end = lead.cardProps.askTime?.replace(/^Today /, '') || 'Reply';
    row.action = channel
      ? askActionLabel(channel, session.prospect_name?.trim().split(/\s+/)[0] || 'them')
      : 'Open follow-up';
  } else if (reason === 'due' && reminder) {
    row.href = reminderHref(reminder);
    row.description = 'Reminder due';
    row.end = 'Open';
    row.action = 'Open reminder';
  } else if (reason === 'booking' || reason === 'return') {
    row.description =
      reason === 'booking' ? 'Opened booking, not booked' : 'Came back to your page';
    const signalAt = reason === 'booking' ? session.bookingOpenedAt : session.pageReturnedAt;
    row.end = relativeTime(signalAt!, now).replace(/ ago$/, '');
    if (needsContact(session)) {
      const { label, target } = recoveryAction(session.prospect_name, session.prospect_company);
      row.href = tabHref(lead.id, 'details') + target;
      row.action = label;
    } else row.action = `Write to ${session.prospect_name?.trim().split(/\s+/)[0] || 'them'}`;
  } else if (reason === 'recovery') {
    const { label, target } = recoveryAction(session.prospect_name, session.prospect_company);
    row.href = tabHref(lead.id, 'details') + target;
    row.description = 'No way to reach them';
    row.end = 'Add';
    row.action = label;
  } else if (reason === 'needs' && autopilotNeed) {
    const { reason, manualChannel } = autopilotNeed;
    row.description = manualChannel
      ? manualFollowupLabel[manualChannel]
      : needCopy(reason, lead.id).text;
    row.action = manualChannel ? 'Open' : 'Open follow-up';
  } else if (reason === 'needs') {
    row.href = tabHref(lead.id, 'details');
    row.description =
      lead.status === 'Needs conversation' ? 'Add what you talked about' : lead.status;
    row.action = needsLeadAction(lead.status);
    row.end = row.action === 'Review' ? 'Review' : 'Add';
  } else if (reason === 'send') {
    row.description =
      session.problems.find((problem) => problem.trim())?.trim() ||
      session.custom_problems?.trim() ||
      'Send your follow-up';
    row.action = `Write to ${session.prospect_name?.trim().split(/\s+/)[0] || 'them'}`;
  } else {
    row.description = lead.state.sent && !lead.opened ? 'Not opened yet' : lead.status;
  }
  return row;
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
  rep,
  due = [],
  followups = [],
  autopilotPlanned = [],
  autopilotNeeds = [],
  batch = [],
  rightMoment = false,
  autopilot,
  firstRun,
}: {
  /** Before anyone is saved: shown instead of the count and the lists, which would all read zero. */
  firstRun?: ReactNode;
  due?: DueFollowup[];
  owner?: string;
  sessions: BoardSession[];
  events: EventSummary[];
  timezone: string;
  reviewBeforeLive: boolean;
  phoneOff?: boolean;
  now: Date;
  setupWarnings?: string[];
  rep?: { name?: string | null; photoUrl?: string | null };
  followups?: FollowupItem[];
  autopilotPlanned?: string[];
  autopilotNeeds?: Pick<NeedItem, 'sessionId' | 'kind' | 'reason' | 'manualChannel'>[];
  batch?: BatchItem[];
  rightMoment?: boolean;
  autopilot?: ReactNode;
}) {
  const dateContext = boardDateContext(now, timezone);
  const formatTimestamp = boardTimestamp(dateContext);
  const context = {
    eventNames: new Map(events.map(({ id, name }) => [id, name])),
    timezone: dateContext.timezone,
    formatTimestamp,
    reviewBeforeLive,
    phoneOff,
    now,
  };
  const { mode, event } = todayMode(events, dateContext.today);
  const leads = sessions.map((session) => ({
    ...buildLead(session, context),
    dropped: session.followup_outcome === 'dropped',
  }));
  const planned = new Set(autopilotPlanned);
  const byId = new Map(leads.map((lead) => [lead.id, lead]));
  const dueByLead = Map.groupBy(
    due.filter(
      ({ sessionId }) =>
        byId.has(sessionId) && !byId.get(sessionId)?.dropped && !planned.has(sessionId),
    ),
    (item) => item.sessionId,
  );
  const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: dateContext.timezone });
  const isToday = (lead: Lead) =>
    Number.isFinite(lead.registeredAt) && localDay.format(lead.registeredAt) === dateContext.today;
  const { replyNow, needsYou, metCount } = todaySections(leads, {
    mode,
    eventId: event?.id,
    now: now.getTime(),
    isToday,
  });
  const inView = (lead: Lead) =>
    mode === 'live'
      ? lead.eventId === event?.id && isToday(lead)
      : now.getTime() - lead.registeredAt <= 7 * 86_400_000;
  // Everything is filled in but nothing was sent: the follow-up itself is the work.
  const toSend = leads.filter(
    (lead) =>
      inView(lead) &&
      !planned.has(lead.id) &&
      !lead.dropped &&
      !lead.booked &&
      !lead.state.sent &&
      !lead.state.metInPerson &&
      lead.cardProps.session.followup_outcome !== 'replied',
  );
  const batchIds = new Set(batch.map(({ sessionId }) => sessionId));
  const autopilotByLead = new Map(
    autopilotNeeds
      .filter(
        ({ sessionId, reason }) =>
          reason !== 'mailbox' && byId.has(sessionId) && !planned.has(sessionId),
      )
      .map((item) => [item.sessionId, item]),
  );
  const queue = todayQueue({
    callback: leads
      .filter(
        ({ cardProps: { session }, booked }) =>
          session.callbackRequestedAt &&
          !booked &&
          !session.followup_outcome &&
          ![session.followup_sent_at, session.lastSentAt].some(
            (at) => Date.parse(at ?? '') >= Date.parse(session.callbackRequestedAt!),
          ),
      )
      .sort(
        (a, b) =>
          Date.parse(a.cardProps.session.callbackRequestedAt!) -
          Date.parse(b.cardProps.session.callbackRequestedAt!),
      ),
    reply: replyNow,
    due: [...dueByLead.keys()].map((id) => ({ id })),
    booking: leads
      .filter(
        ({ id, booked, cardProps }) =>
          !planned.has(id) && openedNotBooked(cardProps.session, booked, now.getTime()),
      )
      .sort(
        (a, b) =>
          Date.parse(b.cardProps.session.bookingOpenedAt!) -
          Date.parse(a.cardProps.session.bookingOpenedAt!),
      ),
    return: rightMoment
      ? leads
          .filter(
            ({ id, booked, cardProps }) =>
              !planned.has(id) && cameBackToPage(cardProps.session, booked, now.getTime()),
          )
          .sort(
            (a, b) =>
              Date.parse(b.cardProps.session.pageReturnedAt!) -
              Date.parse(a.cardProps.session.pageReturnedAt!),
          )
      : [],
    recovery: leads
      .filter(({ id, cardProps }) => !planned.has(id) && needsContact(cardProps.session))
      .sort(todayWorkOrder),
    needs: [
      ...needsYou.filter(({ id }) => !planned.has(id)),
      ...Array.from(autopilotByLead.keys(), (id) => ({ id })),
    ],
    send: toSend.sort(todayWorkOrder),
    batch: batch.map(({ sessionId }) => ({ id: sessionId })),
  });
  const visibleBatch = rightMoment
    ? batch.filter(({ sessionId }) => {
        const reason = queue.assigned.get(sessionId);
        return reason !== 'booking' && reason !== 'return';
      })
    : batch;
  const waitingCount = queue.count;
  const todo = [...queue.assigned.keys()]
    .filter(
      (id) => !batchIds.has(id) || !['batch', 'send', 'needs'].includes(queue.assigned.get(id)!),
    )
    .map((id) => byId.get(id)!);
  const next = todo.shift();
  const nextReason = next ? queue.assigned.get(next.id) : undefined;
  const makeRow = (lead: Lead) =>
    rowFor(
      lead,
      queue.assigned.get(lead.id),
      dueByLead.get(lead.id)?.[0],
      autopilotByLead.get(lead.id),
    );
  const hero = next && makeRow(next);
  const nextUp = hero ? (
    <NextUp row={hero} phoneOff={phoneOff} quiet={visibleBatch.length > 0} />
  ) : null;
  const recent = leads.filter((lead) => !queue.assigned.has(lead.id) && inView(lead));
  const done = recent.sort((a, b) => b.registeredAt - a.registeredAt);
  const waiting = replyNow.reduce(
    (count, lead) =>
      lead.id !== next?.id && lead.asked
        ? count + (lead.cardProps.session.openRequestIds?.length || 1)
        : count,
    0,
  );
  const extraReminders = [...dueByLead].flatMap(([id, items]) =>
    id === next?.id && nextReason === 'due' ? items.slice(1) : items,
  );
  const met = leads.filter((lead) => (event ? lead.eventId === event.id : isToday(lead)));
  const sent = met.filter((lead) => lead.state.sent).length;

  return (
    <section className={styles.todayBoard} aria-label="Today">
      <RequestRefresh requestIds={sessions.flatMap((s) => s.openRequestIds ?? [])} />
      <header className={styles.todayHeader}>
        <div className="min-w-0">
          <EventSheet
            current={event && { id: event.id, name: event.name }}
            others={events.filter(({ id }) => id !== event?.id)}
            live={event?.event_date === dateContext.today}
            over={mode === 'over'}
          />
          <h1 className={styles.pageTitle}>Today</h1>
        </div>
        <div className={styles.todayTools}>
          <SetupButton warnings={setupWarnings} {...rep} />
          <ShowQr label="My QR" iconClassName={styles.roundControl} />
        </div>
      </header>

      {firstRun ?? (
        <>
          <div className={styles.score}>
            <span className={styles.scoreWaiting}>
              <span aria-hidden="true">
                <LiveCount value={waitingCount} scope={event?.id} />
              </span>
              <span>
                <span className="sr-only">{waitingCount} </span>
                {waitingCount ? 'waiting on you' : 'All clear'}
              </span>
            </span>
            <span className={styles.label}>
              {event ? metCount : met.length} met · {sent} sent
            </span>
            <SentCapsules met={event ? metCount : met.length} sent={sent} />
          </div>

          {nextReason === 'callback' && nextUp}
          {autopilot}
          <BatchReview items={visibleBatch} />
          <TodayTabs
            replies={waiting}
            hero={nextReason !== 'callback' && nextUp}
            todo={
              <TodayRows
                rows={todo.map(makeRow)}
                empty={next || visibleBatch.length ? 'Nothing else to do.' : 'All clear.'}
              />
            }
            done={<TodayRows rows={done.map(makeRow)} empty="Nobody here yet." />}
          />
        </>
      )}

      {owner ? (
        <PhoneDrafts
          key={owner}
          leads={sessions.map(({ id, prospect_name }) => ({ id, name: prospect_name }))}
        />
      ) : null}
      {followups.some(({ sessionId }) => !planned.has(sessionId)) ? (
        <details className={styles.folded}>
          <summary>Unopened card drafts</summary>
          <div className={styles.foldedBody}>
            {followups
              .filter(({ sessionId }) => !planned.has(sessionId))
              .map((item) => (
                <FollowupCard key={item.sessionId} item={item} />
              ))}
          </div>
        </details>
      ) : null}
      {extraReminders.length ? (
        <details className={styles.folded}>
          <summary>More reminders · {extraReminders.length}</summary>
          <div className={styles.foldedBody}>
            {extraReminders.map((item) => (
              <Link className={styles.workRow} key={item.versionId} href={reminderHref(item)}>
                <span>
                  <bdi>{item.name}</bdi>
                  <small>
                    {composerChannelLabels[item.channel as ComposerChannel] ?? item.channel} ·{' '}
                    {formatTimestamp(item.dueAt)}
                  </small>
                </span>
              </Link>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

function NextUp({ row, phoneOff, quiet }: { row: Row; phoneOff: boolean; quiet: boolean }) {
  const { session } = row.lead.cardProps;
  const phone = phoneOff
    ? null
    : (phoneHref(session.prospect_phone) ?? phoneHref(session.prospect_submitted_phone));
  const Icon =
    session.openRequest?.channel === 'call'
      ? Phone
      : row.action === 'Open reminder'
        ? Bell
        : row.action === 'Search LinkedIn'
          ? Search
          : Pencil;
  const topic = session.problems.find((value) => value.trim()) || session.custom_problems?.trim();
  const subtitle =
    session.prospect_company?.trim() || (!session.prospect_name?.trim() && topic) || '';
  const name =
    row.description === 'No way to reach them' && !topic
      ? session.prospect_name?.trim() || 'No name yet'
      : row.lead.name;
  return (
    <article className={styles.nextUp} aria-label="Next up" data-quiet={quiet || undefined}>
      <p className={styles.label}>
        <span className={styles.queueDot} aria-hidden="true" /> Next up
      </p>
      <h2>
        <bdi>{name}</bdi>
      </h2>
      {subtitle ? (
        <p className={styles.nextUpCompany}>
          <bdi>{subtitle}</bdi>
        </p>
      ) : null}
      <p className={styles.nextUpReason}>{row.description}</p>
      <div className={styles.nextUpActions}>
        <Link className={styles.nextUpPrimary} href={row.href} transitionTypes={['nav-forward']}>
          <Icon size={20} aria-hidden="true" />
          <bdi>{row.action}</bdi>
        </Link>
        {phone ? (
          <a href={phone} className={styles.nextUpCall} aria-label={`Call ${name}`}>
            <Phone size={20} aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </article>
  );
}

function TodayRows({ rows, empty }: { rows: Row[]; empty: string }) {
  const renderRow = ({ lead, href, description, end }: Row) => (
    <li key={lead.id}>
      <Link
        href={href}
        className={styles.todayWorkRow}
        data-reply={lead.asked || undefined}
        transitionTypes={['nav-forward']}
      >
        <span className={styles.workRing} aria-hidden="true" />
        <span className={styles.workText}>
          <strong>
            <bdi>{lead.name}</bdi>
          </strong>
          <small>
            <bdi>{description}</bdi>
          </small>
        </span>
        <span className={styles.workEnd}>{end}</span>
      </Link>
    </li>
  );
  return rows.length ? (
    <div className={styles.workList}>
      <ul>{rows.slice(0, 5).map(renderRow)}</ul>
      {rows.length > 5 ? (
        <details className={styles.folded}>
          <summary>See all</summary>
          <ul>{rows.slice(5).map(renderRow)}</ul>
        </details>
      ) : null}
    </div>
  ) : (
    <p className={styles.emptyWork}>{empty}</p>
  );
}

const CAPSULES = 12;

/** One capsule per person met, filled when sent; beyond twelve they stand for the share. */
function SentCapsules({ met, sent }: { met: number; sent: number }) {
  if (!met) return null;
  const count = Math.min(met, CAPSULES);
  const done = Math.min(sent, met);
  const share = Math.round((done / met) * count);
  // Neither "none sent" nor "all sent" may be a rounding result.
  const filled = done === 0 ? 0 : done === met ? count : Math.min(count - 1, Math.max(1, share));
  return (
    <span className={styles.capsules} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} data-on={i < filled || undefined} />
      ))}
    </span>
  );
}
