import { buildLead } from '../lead-card';
import { LeadList } from './lead-list';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import { boardDateContext, boardTimestamp, relativeTime } from '@/lib/rep/board';
import type { ReactNode } from 'react';
import { attentionReason } from '@/lib/rep/events';
import {
  newestLeadsFirst,
  peopleStatus,
  shortAge,
  type PeopleChip,
  type PeopleLead,
} from '@/lib/rep/people';
import styles from '../signal.module.css';

export function People({
  sessions,
  events,
  eventId,
  filter,
  timezone,
  reviewBeforeLive,
  phoneOff = false,
  now,
  action,
}: {
  sessions: BoardSession[];
  events: EventSummary[];
  eventId?: string;
  filter?: 'needs-you';
  timezone: string;
  reviewBeforeLive: boolean;
  phoneOff?: boolean;
  now: Date;
  /** The round + in the header. */
  action?: ReactNode;
}) {
  const dateContext = boardDateContext(now, timezone);
  const context = {
    eventNames: new Map(events.map(({ id, name }) => [id, name])),
    timezone: dateContext.timezone,
    formatTimestamp: boardTimestamp(dateContext),
    reviewBeforeLive,
    phoneOff,
    now,
  };
  const leads: PeopleLead[] = newestLeadsFirst(
    sessions.map((session) => {
      const lead = buildLead(session, context);
      return {
        id: lead.id,
        eventId: lead.eventId,
        group: lead.group,
        cardFree: lead.cardFree,
        attention: (!lead.cardFree || !lead.state.complete) && attentionReason(lead.state) !== null,
        name: lead.name,
        company: session.prospect_company?.trim() || null,
        subtitle: lead.company,
        meeting: lead.asked && lead.state.booked ? lead.bookingTime : null,
        eventName: context.eventNames.get(session.event_id) ?? null,
        initials: lead.initials,
        status: peopleStatus({
          group: lead.group,
          pageStatus: lead.status,
          cardFree: lead.cardFree,
          asked: lead.asked,
          bookingTime: lead.bookingTime,
        }),
        age: shortAge(relativeTime(session.registered_at, now)),
        searchText: lead.searchText,
        note: session.memorable_info?.trim() || null,
        problems: session.problems,
        customProblems: session.custom_problems?.trim() || null,
        registeredAt: lead.registeredAt,
      };
    }),
  );
  const known = events.some(({ id }) => id === eventId);
  // ?filter=needs-you with an event keeps that event as the scope; otherwise ?event= picks a chip.
  const chip: PeopleChip = filter ? filter : known ? `event:${eventId}` : 'all';
  const scope = filter && known ? eventId : undefined;

  return (
    <section className={styles.board} aria-label="People">
      <div className={styles.boardHeader}>
        <h1 className={styles.pageTitle}>People</h1>
        {action}
      </div>
      <LeadList
        key={`${chip}:${scope ?? ''}`}
        leads={leads}
        events={events.map(({ id, name, event_date }) => ({ id, name, eventDate: event_date }))}
        chip={chip}
        scope={scope}
      />
    </section>
  );
}
