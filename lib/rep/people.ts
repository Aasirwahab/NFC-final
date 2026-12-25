import { shortDate, type LeadGroup } from '@/lib/rep/board';

/** One person on the People tab: plain data, so it can cross to the client list. */
export type PeopleLead = {
  stage?: string;
  scheduled?: boolean;
  nextAction?: string;
  autopilotAction?: string;
  channels?: string[];
  noContact?: boolean;
  /** Opened the booking calendar and did not book. */
  openedBooking?: boolean;
  lastActivity?: number;
  id: string;
  eventId: string;
  group: LeadGroup | null;
  /** Captured without a card. */
  cardFree: boolean;
  /** Counts toward the "to fix" badge (same rule as the Events screens). */
  attention: boolean;
  name: string;
  /** The company as typed; null when there is none. */
  company: string | null;
  /** What rows show under the name: the company, or for an unnamed lead the first problem. */
  subtitle: string | null;
  eventName: string | null;
  /** Meeting time when the lead is booked but the row says Reply now. */
  meeting: string | null;
  initials: string;
  opens?: number;
  profileIssue?: string;
  photoUrl?: string | null;
  /** Status word for the row: Reply now, Needs you, Waiting, Hot, or the next action. */
  status: string;
  /** Short age for search results: "6d", "3h", "just now". */
  age: string;
  /** Everything the search looks in, one string. */
  searchText: string;
  /** The rep's private note: never leaves this screen. */
  note: string | null;
  problems: string[];
  customProblems: string | null;
  registeredAt: number;
};

export type PeopleEvent = { id: string; name: string; eventDate: string | null };

/** all, a lead group (hot, waiting) or card-free, or `event:<id>`. */
export type PeopleChip = 'all' | 'hot' | 'waiting' | 'card-free' | 'needs-you' | `event:${string}`;

export const groupChips = [
  { key: 'all', label: 'All' },
  { key: 'hot', label: 'Hot' },
  { key: 'waiting', label: 'Waiting' },
  { key: 'card-free', label: 'Without a card' },
  { key: 'needs-you', label: 'Needs you' },
] as const satisfies readonly { key: PeopleChip; label: string }[];

export const NO_EVENT = 'none';
export const PREVIEW_ROWS = 2;
export const RESULT_PAGE = 20;

export function filterLeads<T extends { searchText: string }>(leads: T[], search: string): T[] {
  const query = search.trim().toLowerCase();
  return query ? leads.filter(({ searchText }) => searchText.toLowerCase().includes(query)) : leads;
}

export function chipMatches(
  lead: Pick<PeopleLead, 'group' | 'eventId' | 'cardFree' | 'attention'>,
  chip: PeopleChip,
) {
  if (chip === 'all') return true;
  if (chip === 'card-free') return lead.cardFree;
  if (chip === 'needs-you') return lead.attention;
  if (chip.startsWith('event:')) return lead.eventId === chip.slice('event:'.length);
  return lead.group === chip;
}

/**
 * Events by the most recent person met there, then by event date, then as they arrived.
 * "Unsorted" goes last.
 */
export function newestEventsFirst<T extends { id: string; name: string; eventDate: string | null }>(
  events: T[],
  leads: Pick<PeopleLead, 'eventId' | 'registeredAt'>[],
): T[] {
  const latest = new Map<string, number>();
  for (const { eventId, registeredAt } of leads)
    if (registeredAt > (latest.get(eventId) ?? -Infinity)) latest.set(eventId, registeredAt);
  const key = ({ id, eventDate }: T) => {
    const dated = Date.parse(eventDate ?? '');
    return latest.get(id) ?? (Number.isFinite(dated) ? dated : -Infinity);
  };
  return events
    .map((event, index) => ({ event, index }))
    .sort(
      (a, b) =>
        Number(a.event.name === 'Unsorted') - Number(b.event.name === 'Unsorted') ||
        key(b.event) - key(a.event) ||
        a.index - b.index,
    )
    .map(({ event }) => event);
}

/** "2026-12-08" as "8 Dec". */
export function eventShortDate(eventDate: string | null): string | null {
  const match = /^\d{4}-\d{2}-\d{2}/.exec(eventDate ?? '');
  return match ? shortDate(match[0]) || null : null;
}

export type EventSection = {
  id: string;
  name: string;
  date: string | null;
  leads: PeopleLead[];
};

/** One section per event with people in it (newest event first), then "No event". */
export function eventSections(leads: PeopleLead[], events: PeopleEvent[]): EventSection[] {
  const known = new Set(events.map(({ id }) => id));
  const byEvent = new Map<string, PeopleLead[]>();
  const orphans: PeopleLead[] = [];
  // One pass; each bucket keeps the order the leads arrived in (newest first).
  for (const lead of leads) {
    if (!known.has(lead.eventId)) orphans.push(lead);
    else {
      const bucket = byEvent.get(lead.eventId);
      if (bucket) bucket.push(lead);
      else byEvent.set(lead.eventId, [lead]);
    }
  }
  const sections = newestEventsFirst(events, leads).map(({ id, name, eventDate }) => ({
    id,
    name,
    date: eventShortDate(eventDate),
    leads: byEvent.get(id) ?? [],
  }));
  if (orphans.length) sections.push({ id: NO_EVENT, name: 'No event', date: null, leads: orphans });
  return sections.filter(({ leads: rows }) => rows.length > 0);
}

/** Newest first, ties by id, so every list built from it has one stable order. */
export function newestLeadsFirst<T extends { registeredAt: number; id: string }>(leads: T[]): T[] {
  return [...leads].sort((a, b) => b.registeredAt - a.registeredAt || a.id.localeCompare(b.id));
}

/**
 * The status word a row shows. Chips filter by group; the word stays specific: what the rep
 * would do next, or what state the lead is in.
 */
export function peopleStatus({
  group,
  pageStatus,
  cardFree,
  asked,
  bookingTime,
}: {
  group: LeadGroup | null;
  pageStatus: string;
  cardFree: boolean;
  asked: boolean;
  bookingTime: string | null;
}) {
  if (asked) return 'Reply now';
  if (pageStatus === 'Booked') return bookingTime ? `Booked · ${bookingTime}` : 'Booked';
  switch (group) {
    case 'needs-you':
      return pageStatus === 'Needs conversation' ? 'Add notes' : pageStatus;
    case 'waiting':
      return 'Waiting';
    case 'hot':
      return 'Viewed';
    case 'saved':
      return cardFree ? 'Send follow-up' : pageStatus;
    default:
      return pageStatus;
  }
}

/** "6d ago" as "6d". */
export function shortAge(relative: string): string {
  return relative.replace(/ ago$/, '');
}

export type TextPart = { text: string; match: boolean };

/** Splits text around every case-insensitive occurrence of the query, for <mark>. */
export function highlightParts(text: string, search: string): TextPart[] {
  const query = search.trim();
  if (!query) return [{ text, match: false }];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const parts: TextPart[] = [];
  let last = 0;
  for (const found of text.matchAll(pattern)) {
    if (!found[0]) continue;
    if (found.index > last) parts.push({ text: text.slice(last, found.index), match: false });
    parts.push({ text: found[0], match: true });
    last = found.index + found[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts.length ? parts : [{ text, match: false }];
}
