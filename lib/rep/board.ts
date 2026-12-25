import { leadLabel } from '@/lib/domain/lead-label';
import type { BoardSession } from '@/lib/db/rep';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import { hasConversation } from '@/lib/domain/pitch';
import { heldForReview } from '@/lib/domain/render-state';
export { whatsappHref } from '@/lib/landing/contact-links';

export type LeadState = {
  viewed: boolean;
  booked: boolean;
  complete: boolean;
  enrichment: string;
  held: boolean;
  edited: boolean;
  approved: boolean;
  /** The rep met them and has nothing to send: the follow-up is done. */
  metInPerson?: boolean;
  /** The rep marked a follow-up sent: the ball is with them now. */
  sent?: boolean;
};

export type LeadStateSession = Pick<
  BoardSession,
  | 'first_viewed_at'
  | 'problems'
  | 'custom_problems'
  | 'enrichment_status'
  | 'has_rep_pitch'
  | 'details_revision'
  | 'pitch_approved_revision'
  | 'bookings'
  | 'followup_outcome'
> &
  Partial<Pick<BoardSession, 'followup_sent_at'>>;

export function boardLeadState(session: LeadStateSession, reviewBeforeLive: boolean): LeadState {
  return {
    viewed: Boolean(session.first_viewed_at),
    booked: session.bookings.some(isActiveBooking),
    complete: hasConversation(session),
    enrichment: session.enrichment_status,
    held: !session.has_rep_pitch && heldForReview(reviewBeforeLive, session),
    edited: session.has_rep_pitch,
    approved: session.pitch_approved_revision === session.details_revision,
    metInPerson: session.followup_outcome === 'met_in_person',
    sent: Boolean(session.followup_sent_at),
  };
}

export function isActiveBooking({ status }: { status: string }): boolean {
  return status === 'confirmed' || status === 'rescheduled';
}

export function compareBookingStarts(a: number, b: number, now: number): number {
  if (a === b) return 0;
  if (!Number.isFinite(a)) return 1;
  if (!Number.isFinite(b)) return -1;
  if (a >= now) return b >= now ? a - b : -1;
  return b >= now ? 1 : b - a;
}

export function boardBookingStart(bookings: BoardSession['bookings'], now: number): number {
  return (
    bookings
      .filter(isActiveBooking)
      .map(({ starts_at }) => Date.parse(starts_at ?? ''))
      .filter(Number.isFinite)
      .sort((a, b) => compareBookingStarts(a, b, now))[0] ?? Number.POSITIVE_INFINITY
  );
}

export function peopleHref(eventId?: string, filter?: 'needs-you'): string {
  const params = new URLSearchParams();
  if (eventId) params.set('event', eventId);
  if (filter) params.set('filter', filter);
  const query = params.toString();
  return query ? `/people?${query}` : '/people';
}

export function boardDate(now: Date, timeZone: string): string {
  return boardDateContext(now, timeZone).today;
}

export function boardDateContext(now: Date, timezone: string) {
  const options = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  } as const;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    timezone = 'UTC';
    formatter = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone });
  }
  return { today: formatter.format(now), timezone };
}

export function boardTimestamp({ today, timezone }: ReturnType<typeof boardDateContext>) {
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const localDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short' });
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
  });
  return (timestamp: number): string => {
    if (!Number.isFinite(timestamp)) return 'Unknown time';
    const date = localDay.format(timestamp);
    const time = clock.format(timestamp);
    if (date === today) return `Today ${time}`;
    if (date === yesterday) return `Yesterday ${time}`;
    const [, month, day] = date.split('-');
    return `${weekday.format(timestamp)} ${Number(day)} ${SHORT_MONTHS[Number(month) - 1]} · ${time}`;
  };
}

export function needsAttention(lead: LeadState): boolean {
  return (
    !lead.complete ||
    (!lead.edited &&
      ((!lead.approved && lead.enrichment === 'failed') ||
        (lead.held && lead.enrichment === 'completed')))
  );
}

export const leadGroups = [
  { key: 'reply-now', label: 'Reply now' },
  { key: 'needs-you', label: 'Needs you' },
  { key: 'waiting', label: 'Waiting on them' },
  { key: 'hot', label: 'Hot' },
  { key: 'saved', label: 'Saved' },
] as const;

export type LeadGroup = (typeof leadGroups)[number]['key'];

export function leadGroup(
  lead: LeadState,
  hasOpenRequest: boolean,
  { cardFree = false } = {},
): LeadGroup | null {
  if (cardFree) return lead.complete ? 'saved' : 'needs-you';
  if (lead.booked) return lead.complete ? 'waiting' : 'needs-you';
  if (hasOpenRequest) return 'reply-now';
  if (needsAttention(lead)) return 'needs-you';
  // A sent follow-up waits on them, even once they have viewed the page.
  if (lead.sent) return 'waiting';
  if (lead.metInPerson) return 'saved';
  if (lead.viewed) return 'hot';
  if (
    !lead.held &&
    (lead.edited || lead.enrichment === 'completed' || lead.enrichment === 'failed')
  )
    return 'waiting';
  return null;
}

/** Whether marking this lead sent would put it in Waiting on them (it may stay Saved or Needs you). */
export function sentMovesToWaiting(lead: LeadState, { cardFree = false } = {}): boolean {
  return leadGroup({ ...lead, sent: true }, false, { cardFree }) === 'waiting';
}

export function leadStatus(lead: LeadState, cardFree = false): string {
  if (!lead.complete) return 'Needs conversation';
  if (cardFree) return 'Saved';
  if (lead.booked) return 'Booked';
  if (lead.metInPerson) return 'Met in person';
  if (lead.held && needsAttention(lead)) return 'Review note';
  if (!lead.edited && lead.enrichment === 'failed') return 'Check draft';
  if (lead.viewed) return 'Viewed';
  if (!lead.held && (lead.edited || lead.enrichment === 'completed')) return 'Live';
  if (lead.enrichment === 'processing' || lead.enrichment === 'queued') return 'Writing note';
  return 'Met';
}

export function relativeTime(iso: string, now: Date): string {
  const elapsed = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(elapsed)) return 'Unknown time';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

// Mirrors the date window and tie-breaks used when a new card is registered.
// Events already arrive in newest-created order.
export function activeBoardEvent<T extends { name: string; event_date: string | null }>(
  events: T[],
  today: string,
): T | undefined {
  const start = Date.parse(today);
  return events
    .flatMap((event) => {
      if (!event.event_date || event.name === 'Unsorted') return [];
      const offset = (Date.parse(event.event_date) - start) / 86_400_000;
      return offset >= -2 && offset <= 1 ? [{ event, offset }] : [];
    })
    .sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset) || b.offset - a.offset)[0]?.event;
}

/** Outside the registration window, use the closest dated event for the archive cutoff. */
export function nearestBoardEvent<T extends { name: string; event_date: string | null }>(
  events: T[],
  today: string,
): T | undefined {
  const active = activeBoardEvent(events, today);
  if (active) return active;
  const date = Date.parse(today);
  return events
    .flatMap((event) => {
      const offset = Date.parse(event.event_date ?? '') - date;
      return event.name !== 'Unsorted' && Number.isFinite(offset) ? [{ event, offset }] : [];
    })
    .sort((a, b) => Math.abs(a.offset) - Math.abs(b.offset) || b.offset - a.offset)[0]?.event;
}

export function leadTitle(
  session: Pick<BoardSession, 'prospect_name'> &
    Partial<Pick<BoardSession, 'prospect_company' | 'linkedin_url'>>,
): string {
  return leadLabel(session);
}

/** The muted line under the title: the company; for an unnamed lead the first problem, else when and where it was scanned. */
export function leadSubtitle(
  session: Pick<
    BoardSession,
    'prospect_name' | 'prospect_company' | 'problems' | 'registered_at' | 'cards'
  >,
  now: Date,
  event?: string,
): string | null {
  const company = session.prospect_company?.trim();
  if (company && session.prospect_name?.trim()) return company;
  if (session.prospect_name?.trim()) return null;
  const problem = session.problems.find((value) => value.trim())?.trim();
  if (problem) return problem;
  // Only a card or QR lead was scanned; a lead typed in by hand was added.
  const when = `${session.cards ? 'Scanned' : 'Added'} ${relativeTime(session.registered_at, now)}`;
  return event && event !== 'Unsorted' ? `${when} · ${event}` : when;
}

/** The one big action on a Reply now card: what the rep does for this prospect's ask. */
export function askActionLabel(channel: RequestChannel, first: string): string {
  switch (channel) {
    case 'linkedin':
      return `Message ${first}`; // the "in" icon and the ask line name the channel; keeps it one line at 320px
    case 'whatsapp':
      return `WhatsApp ${first}`;
    case 'email':
      return `Email ${first}`;
    case 'call':
      return `Call ${first}`;
    case 'text':
      return `Text ${first}`;
  }
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** A day as "8 Dec": a "YYYY-MM-DD" string (a calendar date) or a moment in the given timezone. */
export function shortDate(value: string | number | Date, timeZone = 'UTC'): string {
  let ymd: string | undefined;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) ymd = value;
  else {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) {
      try {
        ymd = new Intl.DateTimeFormat('en-CA', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(date);
      } catch {
        ymd = date.toISOString().slice(0, 10);
      }
    }
  }
  const [, month, day] = ymd?.split('-') ?? [];
  const name = SHORT_MONTHS[Number(month) - 1];
  return name ? `${Number(day)} ${name}` : '';
}

/** The channel alone, for the status line on an ask. */
export const requestAskChannels: Record<RequestChannel, string> = {
  linkedin: 'LinkedIn',
  call: 'Call',
  text: 'Text',
  whatsapp: 'WhatsApp',
  email: 'Email',
};

export const requestAskLabels: Record<RequestChannel, string> = {
  linkedin: 'Message on LinkedIn',
  call: 'Call me',
  text: 'Text me',
  whatsapp: 'Message on WhatsApp',
  email: 'Email me',
};
