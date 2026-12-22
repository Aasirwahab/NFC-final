import { ArrowLeft, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { z } from 'zod';
import {
  chipMatches,
  eventSections,
  groupChips,
  type PeopleChip,
  type PeopleEvent,
  type PeopleLead,
} from '@/lib/rep/people';
import styles from '../signal.module.css';

/**
 * Walking a People list lead by lead. The URL carries only the list's shape (a chip key and an
 * event id), never a name, company or search text; the return position is the lead's own id
 * in the fragment, which never reaches the server.
 */
export type PeopleFilter = Exclude<(typeof groupChips)[number]['key'], 'all'>;
export type PeopleNav = { chip: PeopleChip; scope?: string; noContact?: boolean };

const filterKeys: readonly string[] = groupChips.map(({ key }) => key).filter((k) => k !== 'all');

export function parsePeopleFilter(value: unknown): PeopleFilter | undefined {
  return typeof value === 'string' && filterKeys.includes(value)
    ? (value as PeopleFilter)
    : undefined;
}

/** The list a lead was opened from, or null when it was not opened from People. */
export function parsePeopleNav(params: {
  from?: unknown;
  event?: unknown;
  filter?: unknown;
  noContact?: unknown;
}): PeopleNav | null {
  if (params.from !== 'people') return null;
  const event = z.uuid().safeParse(params.event).data;
  const filter = parsePeopleFilter(params.filter);
  const nav: PeopleNav = filter
    ? { chip: filter, ...(event ? { scope: event } : {}) }
    : { chip: event ? `event:${event}` : 'all' };
  if (params.filter === 'no-contact' || params.noContact === '1') nav.noContact = true;
  return nav;
}

/** The same shape People's own page reads: ?filter= with an optional ?event= scope, or ?event=. */
export function peopleQuery({ chip, scope, noContact }: PeopleNav): string {
  const query = new URLSearchParams();
  if (chip.startsWith('event:')) {
    const id = z.uuid().safeParse(chip.slice('event:'.length)).data;
    if (id) query.set('event', id);
  } else if (chip !== 'all') {
    query.set('filter', chip);
    const id = z.uuid().safeParse(scope).data;
    if (id) query.set('event', id);
  }
  if (noContact) {
    if (query.has('filter')) query.set('noContact', '1');
    else query.set('filter', 'no-contact');
  }
  return query.toString();
}

export function leadAnchor(id: string) {
  return `lead-${id}`;
}

export function peopleHref(nav: PeopleNav, returnTo?: string) {
  const query = peopleQuery(nav);
  return `/people${query ? `?${query}` : ''}${returnTo ? `#${leadAnchor(returnTo)}` : ''}`;
}

export function leadHref(id: string, nav: PeopleNav) {
  const query = peopleQuery(nav);
  return `/sessions/${id}/edit?from=people${query ? `&${query}` : ''}`;
}

export function matchesPeopleList(lead: PeopleLead, { chip, scope, noContact }: PeopleNav) {
  return (
    chipMatches(lead, chip) && (!scope || lead.eventId === scope) && (!noContact || lead.noContact)
  );
}

export type NextContactState = {
  /** 1-based place of the open lead in the list; null when it has left the list. */
  position: number | null;
  total: number;
  next: string | null;
};

/**
 * The next lead in the order People draws them (event sections, newest first in each). A lead
 * that has left the list (a "Needs you" lead just handled) continues at the top of what remains.
 */
export function nextContact(
  leads: PeopleLead[],
  events: PeopleEvent[],
  currentId: string,
  nav: PeopleNav,
): NextContactState {
  const scoped = leads.filter((lead) => matchesPeopleList(lead, nav));
  const ordered = eventSections(scoped, events).flatMap((section) => section.leads);
  const index = ordered.findIndex(({ id }) => id === currentId);
  if (index < 0) {
    return { position: null, total: ordered.length, next: ordered[0]?.id ?? null };
  }
  return { position: index + 1, total: ordered.length, next: ordered[index + 1]?.id ?? null };
}

export function NextContact({
  currentId,
  nav,
  state,
  listName,
}: {
  currentId: string;
  nav: PeopleNav;
  state: NextContactState;
  /** What the list is called on People: an event name or a chip label. */
  listName: string;
}) {
  return (
    <nav
      aria-label="People list"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
    >
      <Link className={styles.textAction} href={peopleHref(nav, currentId)}>
        <ArrowLeft size={18} aria-hidden="true" />
        <span>
          Back to <bdi>{listName}</bdi>
        </span>
      </Link>
      <span className={styles.label}>
        {state.position ? `${state.position} of ${state.total}` : `${state.total} left`}
      </span>
      {state.next ? (
        <Link className={styles.textAction} href={leadHref(state.next, nav)}>
          <span>
            Next contact<span className="sr-only"> in {listName}</span>
          </span>
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
      ) : (
        <span className={styles.label}>Last contact</span>
      )}
    </nav>
  );
}

/** The name People shows for the list: the chip label, or the event for an event chip/scope. */
export function peopleListName(
  { chip, scope, noContact }: PeopleNav,
  eventNames: Map<string, string>,
) {
  const eventId = chip.startsWith('event:') ? chip.slice('event:'.length) : scope;
  const eventName = eventId ? eventNames.get(eventId) : undefined;
  const label = groupChips.find(({ key }) => key === chip)?.label;
  if (noContact)
    return ['No contact', chip !== 'all' && label, eventName].filter(Boolean).join(' · ');
  if (label && chip !== 'all') return eventName ? `${label} · ${eventName}` : label;
  return eventName ?? 'People';
}
