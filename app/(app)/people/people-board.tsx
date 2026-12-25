import { manualFollowupLabel } from '@/lib/autopilot/copy';
import type { NeedItem, SendItem } from '@/lib/autopilot/view';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { ScreenHeader } from '../screen-header';
import { PageSlide } from '../page-slide';
import { buildLead } from '../lead-card';
import { LeadList } from './lead-list';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import { boardDateContext, boardTimestamp, relativeTime } from '@/lib/rep/board';
import type { ReactNode } from 'react';
import { attentionReason } from '@/lib/rep/events';
import { newestLeadsFirst, peopleStatus, shortAge, type PeopleLead } from '@/lib/rep/people';
import { needsContact } from '@/lib/rep/recovery';
import { openedNotBooked } from '@/lib/rep/today';
import { printedCode } from '@/lib/cards/issue-batch';
import {
  peopleNeedsAction,
  type PeopleFilter,
  type PeopleListChip,
  type PeopleSort,
} from './next-contact';
import styles from '../signal.module.css';

/** The board's sessions as People rows, newest first. Shared with the lead page's next-contact. */
export function peopleLeads(
  sessions: BoardSession[],
  events: EventSummary[],
  {
    timezone,
    reviewBeforeLive,
    phoneOff = false,
    now,
    planned = [],
    needs = [],
  }: {
    timezone: string;
    reviewBeforeLive: boolean;
    phoneOff?: boolean;
    now: Date;
    planned?: Pick<SendItem, 'sessionId' | 'dueAt' | 'checking'>[];
    needs?: Pick<NeedItem, 'sessionId' | 'reason' | 'kind' | 'manualChannel'>[];
  },
): PeopleLead[] {
  const dateContext = boardDateContext(now, timezone);
  const context = {
    eventNames: new Map(events.map(({ id, name }) => [id, name])),
    timezone: dateContext.timezone,
    formatTimestamp: boardTimestamp(dateContext),
    reviewBeforeLive,
    phoneOff,
    now,
  };
  const scheduled = new Map(planned.map((item) => [item.sessionId, item]));
  const held = new Map(
    needs.filter(({ kind }) => kind === 'first').map((item) => [item.sessionId, item]),
  );
  return newestLeadsFirst(
    sessions.map((session) => {
      const lead = buildLead(session, context);
      const channels: string[] = [];
      if (linkedinProfileHref(session.linkedin_url)) channels.push('LinkedIn');
      if (emailHref(session.prospect_email) || emailHref(session.prospect_submitted_email))
        channels.push('Email');
      const hasPhone = Boolean(
        phoneHref(session.prospect_phone) || phoneHref(session.prospect_submitted_phone),
      );
      if (!phoneOff && hasPhone) channels.push('Phone');
      const request = session.openRequest;
      const { dueAt, checking } = scheduled.get(session.id) ?? {};
      const goes =
        !request && !lead.state.booked && !session.followup_outcome
          ? checking
            ? 'Checking'
            : dueAt != null
              ? `Going out ${new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short' }).format(Math.max(dueAt, now.getTime())).replace(',', '')}`
              : null
          : null;
      const outcome = session.followup_outcome;
      const { reason, manualChannel } = held.get(session.id) ?? {};
      const autopilotAction = manualChannel
        ? manualFollowupLabel[manualChannel]
        : reason === 'needs_approval'
          ? 'Ready to send'
          : reason === 'no_email' && !session.prospect_submitted_email
            ? 'Add contact'
            : reason === 'no_email' ||
                (reason &&
                  [
                    'doubtful_name',
                    'personal_address',
                    'unknown_address',
                    'unconfirmed_address',
                  ].includes(reason))
              ? 'Check email'
              : undefined;
      const openedBooking =
        !request && openedNotBooked(session, lead.state.booked, context.now.getTime());
      const [stage, nextAction] =
        outcome === 'dropped'
          ? ['Closed', 'No further outreach']
          : lead.state.booked
            ? ['Booked', request ? 'Review request before call' : 'Prepare for call']
            : request
              ? [
                  'Requested',
                  'Reply via ' +
                    {
                      email: 'email',
                      linkedin: 'LinkedIn',
                      whatsapp: 'WhatsApp',
                      text: 'text',
                      call: 'phone',
                    }[request.channel],
                ]
              : outcome === 'replied'
                ? ['Replied', 'Review reply']
                : lead.state.metInPerson
                  ? ['Met', 'No follow-up planned']
                  : lead.state.sent
                    ? ['Sent', 'Await reply']
                    : manualChannel
                      ? ['Ready', manualFollowupLabel[manualChannel]]
                      : !session.prospect_name?.trim()
                        ? ['Unidentified', 'Confirm name']
                        : !channels.length && !hasPhone
                          ? ['Contact needed', 'Add contact details']
                          : !lead.state.complete
                            ? ['Captured', 'Add meeting notes']
                            : lead.state.held
                              ? ['Review', 'Check prospect page']
                              : ['Ready', 'Write follow-up'];
      const lastActivity = Math.max(
        lead.registeredAt,
        ...[
          session.first_viewed_at,
          session.last_viewed_at,
          session.details_completed_at,
          session.followup_sent_at,
          request?.created_at,
        ]
          .map((value) => (value ? Date.parse(value) : 0))
          .filter(Number.isFinite),
      );
      return {
        photoUrl: session.photoUrl,
        profileIssue: session.profileIssue,
        opens: session.view_count,
        stage,
        scheduled: Boolean(goes),
        autopilotAction,
        nextAction:
          goes || autopilotAction || (openedBooking ? 'Opened booking, not booked' : nextAction),
        openedBooking,
        channels,
        noContact: needsContact(session),
        lastActivity,
        id: lead.id,
        eventId: lead.eventId,
        group: lead.group,
        cardFree: lead.cardFree,
        attention: (!lead.cardFree || !lead.state.complete) && attentionReason(lead.state) !== null,
        name: lead.name,
        company: session.prospect_company?.trim() || null,
        subtitle:
          [
            session.prospect_company?.trim(),
            session.cards && `Card ${printedCode(session.cards.code)}`,
          ]
            .filter(Boolean)
            .join(' · ') || null,
        meeting: lead.state.booked ? lead.bookingTime : null,
        eventName: context.eventNames.get(session.event_id) ?? null,
        initials: lead.initials,
        status:
          goes ||
          peopleStatus({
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
}

export function People({
  owner,
  sessions,
  events,
  eventId,
  filter,
  noContact,
  sort,
  timezone,
  reviewBeforeLive,
  phoneOff = false,
  now,
  action,
  footer,
  planned,
  needs,
}: {
  owner?: string;
  sessions: BoardSession[];
  events: EventSummary[];
  eventId?: string;
  filter?: PeopleFilter;
  noContact?: boolean;
  sort?: PeopleSort;
  timezone: string;
  reviewBeforeLive: boolean;
  phoneOff?: boolean;
  now: Date;
  action?: ReactNode;
  footer?: ReactNode;
  planned?: Parameters<typeof peopleLeads>[2]['planned'];
  needs?: Parameters<typeof peopleLeads>[2]['needs'];
}) {
  const leads = peopleLeads(sessions, events, {
    timezone,
    reviewBeforeLive,
    phoneOff,
    now,
    planned,
    needs,
  });
  const known = events.some(({ id }) => id === eventId);
  // ?filter= with an event keeps that event as the scope; otherwise ?event= picks a chip.
  const chip: PeopleListChip = filter ? filter : known ? `event:${eventId}` : 'all';
  const scope = filter && known ? eventId : undefined;

  return (
    <PageSlide>
      <section className={styles.peopleScreen} aria-label="People">
        <ScreenHeader
          back={{ href: '/dashboard', label: 'Today' }}
          title="People"
          meta={`${leads.length} met · ${leads.filter(peopleNeedsAction).length} to do`}
        />
        <LeadList
          owner={owner}
          key={`${chip}:${scope ?? ''}:${Boolean(noContact)}:${sort ?? ''}`}
          leads={leads}
          events={events.map(({ id, name, event_date }) => ({ id, name, eventDate: event_date }))}
          chip={chip}
          scope={scope}
          noContact={noContact}
          sort={sort}
          tools={action}
        />
        {footer}
      </section>
    </PageSlide>
  );
}
