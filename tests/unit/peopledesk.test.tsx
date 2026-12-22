import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  NextContact,
  leadHref,
  nextContact,
  parsePeopleNav,
  peopleHref,
  peopleListName,
} from '@/app/(app)/people/next-contact';
import type { PeopleEvent, PeopleLead } from '@/lib/rep/people';

const EVENT_A = '11111111-1111-4111-8111-111111111111';
const EVENT_B = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const events: PeopleEvent[] = [
  { id: EVENT_A, name: 'Expo A', eventDate: null },
  { id: EVENT_B, name: 'Expo B', eventDate: null },
];

function lead(n: number, eventId: string, extra: Partial<PeopleLead> = {}): PeopleLead {
  return {
    id: id(n),
    eventId,
    group: null,
    cardFree: false,
    attention: false,
    name: `Person ${n}`,
    company: null,
    subtitle: null,
    eventName: null,
    meeting: null,
    initials: 'P',
    status: 'Waiting',
    age: '1d',
    searchText: `Person ${n}`,
    note: null,
    problems: [],
    customProblems: null,
    registeredAt: 100 - n,
    ...extra,
  };
}

// Newest first: 1, 2, 3 in A; 4 in B.
const leads = [
  lead(1, EVENT_A),
  lead(2, EVENT_A, { attention: true }),
  lead(3, EVENT_A, { attention: true }),
  lead(4, EVENT_B, { attention: true }),
];

describe('People list navigation', () => {
  it('reads only a chip key and an event id from the URL', () => {
    expect(parsePeopleNav({ event: EVENT_A })).toBeNull();
    expect(parsePeopleNav({ from: 'people', event: EVENT_A })).toEqual({
      chip: `event:${EVENT_A}`,
    });
    expect(parsePeopleNav({ from: 'people', filter: 'needs-you', event: EVENT_A })).toEqual({
      chip: 'needs-you',
      scope: EVENT_A,
    });
    expect(parsePeopleNav({ from: 'people', filter: 'Jane Doe', event: 'acme' })).toEqual({
      chip: 'all',
    });
  });

  it('keeps the filter in links and the return position in the fragment only', () => {
    const nav = { chip: 'needs-you' as const, scope: EVENT_A };
    expect(leadHref(id(2), nav)).toBe(
      `/sessions/${id(2)}/edit?from=people&filter=needs-you&event=${EVENT_A}`,
    );
    expect(peopleHref(nav, id(2))).toBe(`/people?filter=needs-you&event=${EVENT_A}#lead-${id(2)}`);
    expect(peopleHref({ chip: `event:${EVENT_B}` })).toBe(`/people?event=${EVENT_B}`);
    expect(peopleHref({ chip: 'all' })).toBe('/people');
  });

  it('walks the event in board order and stops at its end', () => {
    const nav = { chip: `event:${EVENT_A}` as const };
    expect(nextContact(leads, events, id(1), nav)).toEqual({ position: 1, total: 3, next: id(2) });
    expect(nextContact(leads, events, id(3), nav)).toEqual({ position: 3, total: 3, next: null });
  });

  it('stays inside a scoped filter and resumes at the top when the lead leaves it', () => {
    const nav = { chip: 'needs-you' as const, scope: EVENT_A };
    expect(nextContact(leads, events, id(2), nav)).toEqual({ position: 1, total: 2, next: id(3) });
    // Lead 1 is not in "Needs you": continue with what remains.
    expect(nextContact(leads, events, id(1), nav)).toEqual({
      position: null,
      total: 2,
      next: id(2),
    });
  });

  it('renders back and next links without personal data in the URLs', () => {
    const nav = { chip: `event:${EVENT_A}` as const };
    const html = renderToStaticMarkup(
      <NextContact
        currentId={id(1)}
        nav={nav}
        listName={peopleListName(nav, new Map(events.map((e) => [e.id, e.name])))}
        state={nextContact(leads, events, id(1), nav)}
      />,
    );
    expect(html).toContain(`href="/people?event=${EVENT_A}#lead-${id(1)}"`);
    expect(html).toContain(`href="/sessions/${id(2)}/edit?from=people&amp;event=${EVENT_A}"`);
    expect(html).toContain('Expo A');
    expect(html).toContain('1 of 3');
    expect(html).not.toContain('Person');
  });

  it('says when the open lead is the last one', () => {
    const nav = { chip: `event:${EVENT_A}` as const };
    const html = renderToStaticMarkup(
      <NextContact
        currentId={id(3)}
        nav={nav}
        listName="Expo A"
        state={nextContact(leads, events, id(3), nav)}
      />,
    );
    expect(html).toContain('Last contact');
    expect(html).not.toContain('Next contact');
  });
});

import { rememberSearch, searchPosition } from '@/app/(app)/people/search-queue';
describe('private search navigation', () => {
  it('uses result order and stops at the last match', () => {
    const nav = { chip: 'all' as const };
    rememberSearch('repA', nav, 'Test company', [id(3), id(1)]);
    expect(searchPosition('repA', nav, id(3))?.state).toEqual({
      position: 1,
      total: 2,
      next: id(1),
    });
    expect(searchPosition('repA', nav, id(1))?.state.next).toBeNull();
    expect(searchPosition('repA', nav, id(2))).toBeNull();
    expect(leadHref(id(3), nav)).not.toContain('Test');
    expect(peopleHref(nav, id(1))).not.toContain('Test');
  });
  it('isolates reps and event scopes and clears on an unfiltered visit', () => {
    const nav = { chip: 'all' as const };
    rememberSearch('repA', nav, 'test', [id(1)]);
    expect(searchPosition('repB', nav, id(1))).toBeNull();
    expect(searchPosition('repA', { chip: 'hot' }, id(1))).toBeNull();
    expect(
      searchPosition('repA', { chip: ('event:' + EVENT_A) as `event:${string}` }, id(1)),
    ).toBeNull();
    rememberSearch('repA', nav, ' ', [id(1)]);
    expect(searchPosition('repA', nav, id(1))).toBeNull();
  });
});

describe('People sorting and event scope', () => {
  it('puts requests first and keeps the chosen order in the next-contact links', () => {
    const rows = [
      lead(1, EVENT_A, { name: 'Zoe', stage: 'Sent' }),
      lead(2, EVENT_A, { name: 'Mina', stage: 'Requested' }),
      lead(3, EVENT_A, { name: 'Ali', stage: 'Ready' }),
    ];
    expect(nextContact(rows, events, id(2), { chip: 'all', sort: 'next' })).toEqual({
      position: 1,
      total: 3,
      next: id(3),
    });
    expect(nextContact(rows, events, id(3), { chip: 'all', sort: 'name' }).next).toBe(id(2));
    expect(leadHref(id(3), { chip: 'all', sort: 'name' })).toContain('&sort=name');
  });

  it('preserves the event when No contact is the selected chip', () => {
    const nav = { chip: `event:${EVENT_A}` as const, noContact: true };
    expect(peopleHref(nav)).toBe(`/people?event=${EVENT_A}&filter=no-contact`);
    expect(parsePeopleNav({ from: 'people', event: EVENT_A, filter: 'no-contact' })).toEqual(nav);
  });
});
