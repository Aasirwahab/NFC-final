import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { People } from '@/app/(app)/people/people-board';
import { PeopleView, type PeopleViewState } from '@/app/(app)/people/lead-list';
import { LeadAttention } from '@/app/(app)/lead-attention';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import {
  chipMatches,
  eventSections,
  highlightParts,
  newestEventsFirst,
  newestLeadsFirst,
  peopleStatus,
  type PeopleChip,
  type PeopleLead,
} from '@/lib/rep/people';

const now = new Date('2026-12-08T12:00:00Z');
const day = 86_400_000;
const base: BoardSession = {
  id: 'missing',
  event_id: 'event',
  event_sequence_number: 1,
  colour_tag: 'orange',
  prospect_name: 'Missing Details',
  prospect_company: null,
  registered_at: now.toISOString(),
  details_completed_at: null,
  enrichment_status: 'pending',
  first_viewed_at: null,
  linkedin_url: null,
  prospect_email: null,
  prospect_submitted_email: null,
  prospect_phone: null,
  prospect_submitted_phone: null,
  cards: null,
  problems: [],
  custom_problems: null,
  openRequest: null,
  memorable_info: null,
  details_revision: 1,
  pitch_approved_revision: null,
  has_rep_pitch: false,
  bookings: [],
};
const complete = {
  ...base,
  cards: { code: 'STRS0001' },
  problems: ['Delivery'],
  details_completed_at: now.toISOString(),
  enrichment_status: 'completed',
  pitch_approved_revision: 1,
};
const event = (id: string, name: string, event_date: string | null) =>
  ({
    id,
    name,
    event_date,
    location: null,
    target_cards: null,
    next_card_sequence: 1,
  }) as EventSummary;
const events = [
  event('older', 'Port Forum', '2026-12-02'),
  event('event', 'Fleet Summit', '2026-12-08'),
  event('undated', 'Side Meet', null),
];

function people(sessions: BoardSession[], eventId?: string, timezone = 'UTC') {
  return renderToStaticMarkup(
    <People
      sessions={sessions}
      events={events}
      eventId={eventId}
      timezone={timezone}
      reviewBeforeLive={false}
      now={now}
    />,
  );
}

function view(leads: PeopleLead[], state: Partial<PeopleViewState> = {}) {
  return renderToStaticMarkup(
    <PeopleView
      leads={leads}
      events={events.map(({ id, name, event_date }) => ({ id, name, eventDate: event_date }))}
      state={{ search: '', chip: 'all', open: {}, expanded: {}, ...state }}
      onChange={() => {}}
    />,
  );
}

const lead = (id: string, over: Partial<PeopleLead> = {}): PeopleLead => ({
  id,
  eventId: 'event',
  group: 'waiting',
  cardFree: false,
  attention: false,
  name: `Person ${id}`,
  company: null,
  subtitle: null,
  eventName: null,
  meeting: null,
  initials: 'P',
  status: 'Waiting',
  age: '6d',
  searchText: `Person ${id}`,
  note: null,
  problems: [],
  customProblems: null,
  registeredAt: now.getTime(),
  ...over,
});

it('renders the header, the search box and a chip per group and per event, newest event first', () => {
  const html = people([{ ...complete, id: 'a' }]);
  expect(html).toContain('<h1');
  expect(html).toContain('placeholder="Search people or notes"');
  expect(html).toMatch(
    /aria-pressed="true"[^>]*><bdi>All<\/bdi>.*Hot.*Waiting.*Card-free.*Fleet Summit.*Port Forum.*Side Meet/,
  );
  expect(html).not.toContain('Clear search');
});

it('shows a clear button and the match count while searching', () => {
  const html = view([lead('a', { name: 'Tariq', searchText: 'Tariq customs' })], {
    search: 'customs',
  });
  expect(html).toContain('aria-label="Clear search"');
  expect(html).toMatch(/1 match<\/h2>.*Name, note, problem/);
  expect(html).toContain('No other matches. Browse everyone by event.');
  expect(html).not.toContain(', by event');
  expect(view([lead('a'), lead('b')], { search: 'person' })).toContain('2 matches');
  expect(view([lead('a')], { search: 'zzz' })).toMatch(/0 matches.*No matches\. Browse everyone/);
});

it('searches name, company, private note and problems and marks the matched word', () => {
  const leads = [
    lead('name', { name: 'Customs Carl', searchText: 'Customs Carl' }),
    lead('company', { company: 'Customs Co', searchText: 'Person company Customs Co' }),
    lead('note', {
      note: 'Port bottleneck: customs delays at Jebel Ali.',
      searchText: 'Person note Port bottleneck: customs delays at Jebel Ali.',
    }),
    lead('problem', { problems: ['Customs delays'], searchText: 'Person problem Customs delays' }),
    lead('other', { searchText: 'Person other' }),
  ];
  const html = view(leads, { search: 'CUSTOMS' });
  expect(html).toContain('4 matches');
  expect(html.match(/<article/g)).toHaveLength(4);
  expect(html).toMatch(/<mark[^>]*>Customs<\/mark> Carl/);
  expect(html).toMatch(/<mark[^>]*>Customs<\/mark> Co/);
  expect(html).toMatch(/Port bottleneck: <mark[^>]*>customs<\/mark> delays at Jebel Ali\./);
  expect(html).toMatch(/<li[^>]*><mark[^>]*>Customs<\/mark> delays<\/li>/);
  expect(html).toContain('Private note: ');
  expect(html).toContain('Waiting · 6d');
});

it('searches typed problems and shows them as a chip when they match', () => {
  const html = view(
    [
      lead('a', {
        customProblems: 'Late customs paperwork',
        searchText: 'Person a Late customs paperwork',
      }),
    ],
    { search: 'paperwork' },
  );
  expect(html).toMatch(/Late customs <mark[^>]*>paperwork<\/mark>/);
});

it('builds the searchable note, company and problems from the session and keeps the note off the browse list', () => {
  const page = people([
    {
      ...complete,
      id: 'n',
      prospect_company: 'Gulf Freight',
      memorable_info: 'Renewal next month',
      custom_problems: 'Customs delays',
    },
  ]);
  // Browse mode lists people only: the private note shows in search results.
  expect(page).not.toContain('Renewal next month');
  expect(page).toContain('Gulf Freight');
});

it('highlights case-insensitively, escapes the query and keeps the original casing', () => {
  expect(highlightParts('Customs delays', 'CUSTOMS')).toEqual([
    { text: 'Customs', match: true },
    { text: ' delays', match: false },
  ]);
  expect(highlightParts('a (b) c', '(b)')).toEqual([
    { text: 'a ', match: false },
    { text: '(b)', match: true },
    { text: ' c', match: false },
  ]);
  expect(highlightParts('plain', '  ')).toEqual([{ text: 'plain', match: false }]);
  expect(highlightParts('plain', 'x')).toEqual([{ text: 'plain', match: false }]);
});

it('narrows by chip: Hot and Waiting map to lead groups, Card-free to leads without a card', () => {
  const leads = [
    lead('w', { group: 'waiting' }),
    lead('h', { group: 'hot' }),
    lead('s', { group: 'saved', cardFree: true }),
    lead('m', { group: 'saved' }),
    lead('r', { group: 'reply-now' }),
    lead('n', { group: null, eventId: 'other' }),
  ];
  const ids = (chip: PeopleChip) =>
    leads.filter((item) => chipMatches(item, chip)).map(({ id }) => id);
  expect(ids('all')).toEqual(['w', 'h', 's', 'm', 'r', 'n']);
  expect(ids('hot')).toEqual(['h']);
  expect(ids('waiting')).toEqual(['w']);
  expect(ids('card-free')).toEqual(['s']);
  expect(ids('event:other')).toEqual(['n']);
  const html = view(leads, { chip: 'hot' });
  expect(html).toContain('Person h');
  expect(html).not.toContain('Person w');
  expect(html).toMatch(/aria-pressed="true"[^>]*><bdi>Hot<\/bdi>/);
  expect(view(leads, { chip: 'event:undated' })).toContain('Nobody here yet.');
});

it('combines a chip with the search', () => {
  const leads = [
    lead('a', { group: 'hot', searchText: 'Ann customs' }),
    lead('b', { group: 'waiting', searchText: 'Bob customs' }),
  ];
  const html = view(leads, { chip: 'hot', search: 'customs' });
  expect(html).toContain('1 match');
  expect(html.match(/<article/g)).toHaveLength(1);
});

it('preselects the event chip from ?event= and ignores an unknown event', () => {
  const sessions = [
    { ...complete, id: 'a', event_id: 'event' },
    { ...complete, id: 'b', event_id: 'older', prospect_name: 'Older Person' },
  ];
  const picked = people(sessions, 'older');
  expect(picked).toMatch(/aria-pressed="true"[^>]*><bdi>Port Forum<\/bdi>/);
  expect(picked).not.toMatch(/aria-pressed="true"[^>]*><bdi>All<\/bdi>/);
  expect(picked).toContain('Older Person');
  expect(picked).not.toContain('Missing Details');
  expect(people(sessions, '00000000-0000-4000-8000-000000000000')).toMatch(
    /aria-pressed="true"[^>]*><bdi>All<\/bdi>/,
  );
});

it('orders event sections newest first, dated before undated, with No event last', () => {
  const leads = [
    lead('1', { eventId: 'older', registeredAt: now.getTime() - 5 * day }),
    lead('2', { eventId: 'event' }),
    lead('3', { eventId: 'undated', registeredAt: now.getTime() - 9 * day }),
    lead('4', { eventId: 'gone' }),
  ];
  const sections = eventSections(
    leads,
    events.map(({ id, name, event_date }) => ({ id, name, eventDate: event_date })),
  );
  expect(sections.map(({ name }) => name)).toEqual([
    'Fleet Summit',
    'Port Forum',
    'Side Meet',
    'No event',
  ]);
  expect(sections[0]?.date).toBe('8 Dec');
  expect(sections[1]?.date).toBe('2 Dec');
  expect(sections[2]?.date).toBeNull();
  const html = view(leads);
  expect(html).toMatch(
    /Fleet Summit<\/bdi><span[^>]*> · 8 Dec.*Port Forum<\/bdi><span[^>]*> · 2 Dec.*Side Meet.*No event/,
  );
  expect(eventSections([lead('x', { eventId: 'older' })], []).map(({ name }) => name)).toEqual([
    'No event',
  ]);
});

it('opens the newest section, shows two rows then Show N more, and collapses the rest', () => {
  const leads = [
    ...Array.from({ length: 8 }, (_, i) =>
      lead(`s${i}`, { registeredAt: now.getTime() - i * day, group: null, status: 'Met' }),
    ),
    lead('old', { eventId: 'older', name: 'Old Person', registeredAt: now.getTime() - 30 * day }),
  ];
  const html = view(leads);
  expect(html).toMatch(
    /aria-expanded="true".*Fleet Summit<\/bdi><span[^>]*> · 8 Dec<\/span><\/span><span[^>]*>8</,
  );
  expect(html).toContain('Person s0');
  expect(html).toContain('Person s1');
  expect(html).not.toContain('Person s2');
  expect(html).toContain('Show 6 more');
  expect(html).toMatch(/aria-expanded="false".*Port Forum/);
  expect(html).not.toContain('Old Person');
  const more = view(leads, { expanded: { event: true } });
  expect(more).toContain('Person s7');
  expect(more).toContain('Show fewer');
  const opened = view(leads, { open: { older: true, event: false } });
  expect(opened).toContain('Old Person');
  expect(opened).not.toContain('Person s0');
});

it('shows the specific state as the row status, not the group', () => {
  const rows = (sessions: BoardSession[]) => people(sessions as BoardSession[]);
  const first = rows([
    { ...complete, id: 'ask', openRequest: { channel: 'call', created_at: now.toISOString() } },
    { ...base, id: 'needs', cards: { code: 'STRS0002' } },
  ] as BoardSession[]);
  expect(first).toContain('>Reply now<');
  expect(first).toContain('>Add notes<');
  const second = rows([
    { ...complete, id: 'viewed', first_viewed_at: now.toISOString() },
    { ...complete, id: 'free', cards: null },
  ] as BoardSession[]);
  expect(second).toContain('>Viewed<');
  expect(second).toContain('>Card-free<');
  const booked = rows([
    {
      ...complete,
      id: 'booked',
      bookings: [{ status: 'confirmed', starts_at: '2026-12-08T15:00:00Z' }],
    },
    {
      ...complete,
      id: 'ask-booked',
      registered_at: '2026-12-08T11:00:00Z',
      bookings: [{ status: 'confirmed', starts_at: '2026-12-08T15:00:00Z' }],
      openRequest: { channel: 'email', created_at: now.toISOString() },
    },
  ] as BoardSession[]);
  expect(booked).toContain('Booked · Today 15:00');
  expect(booked).toContain('>Reply now<');
  expect(booked).toMatch(/>Reply now<\/p><p[^>]*>Meeting · Today 15:00/);
  const review = rows([
    { ...complete, id: 'r', enrichment_status: 'completed', pitch_approved_revision: null },
    { ...complete, id: 'f', enrichment_status: 'failed', pitch_approved_revision: null },
  ] as BoardSession[]);
  expect(review).toContain('Check draft');
  expect(
    peopleStatus({
      group: 'needs-you',
      pageStatus: 'Review note',
      cardFree: false,
      asked: false,
      bookingTime: null,
    }),
  ).toBe('Review note');
  expect(review).not.toMatch(/Reply now · \d|Waiting on them|Preparing pages|Earlier events/);
});

it('has a Needs you chip with the same rule as the to-fix badge, scoped to an event by link', () => {
  const leads = [
    lead('a', { attention: true, eventId: 'event' }),
    lead('b', { attention: true, eventId: 'older' }),
    lead('c'),
  ];
  expect(leads.filter((l) => chipMatches(l, 'needs-you')).map((l) => l.id)).toEqual(['a', 'b']);
  const scoped = view(leads, { chip: 'needs-you', scope: 'older' });
  expect(scoped).toMatch(/aria-pressed="true"[^>]*><bdi>Needs you<\/bdi>/);
  expect(scoped).toContain('Person b');
  expect(scoped).not.toContain('Person a');
  expect(view(leads, { chip: 'needs-you', open: { event: true } })).toContain('Person a');
  const page = renderToStaticMarkup(
    <People
      sessions={[{ ...base, id: 'x', cards: { code: 'STRS0009' } } as BoardSession]}
      events={events}
      eventId="event"
      filter="needs-you"
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
    />,
  );
  expect(page).toMatch(/aria-pressed="true"[^>]*><bdi>Needs you<\/bdi>/);
  expect(page).toContain('Missing Details');
});

it('sorts people newest first with an id tie-break', () => {
  const sorted = newestLeadsFirst([
    lead('b', { registeredAt: 5 }),
    lead('a', { registeredAt: 5 }),
    lead('c', { registeredAt: 9 }),
  ]);
  expect(sorted.map((l) => l.id)).toEqual(['c', 'a', 'b']);
});

it('draws 20 search results with Show more, and keeps the full count', () => {
  const many = Array.from({ length: 45 }, (_, i) => lead(`m${i}`));
  const html = view(many, { search: 'person' });
  expect(html).toContain('45 matches');
  expect(html.match(/<article/g)).toHaveLength(20);
  expect(html).toContain('Show more (25 left)');
  expect(view(many, { search: 'person', limit: 40 }).match(/<article/g)).toHaveLength(40);
});

it('shows the event, not the first problem, under an unnamed lead in search', () => {
  const html = view(
    [
      lead('u', {
        name: 'Unnamed lead',
        subtitle: 'Idle machine tracking',
        eventName: 'Fleet Summit',
        problems: ['Idle machine tracking'],
        searchText: 'Unnamed lead Idle machine tracking',
      }),
    ],
    { search: 'idle' },
  );
  expect(html).toMatch(/<p class="wrap-anywhere"><bdi>Fleet Summit<\/bdi><\/p>/);
  const card = /<article.*<\/article>/s.exec(html)?.[0] ?? '';
  expect(card.match(/machine tracking/g)).toHaveLength(1);
});

it('lists people whose event is missing under No event, and handles an empty list', () => {
  const html = people([{ ...complete, id: 'p', event_id: 'nowhere' }]);
  expect(html).toContain('No event');
  expect(people([])).toContain('No people yet.');
  expect(people([])).not.toContain('<article');
  expect(people([])).not.toContain('Hot');
});

it('clamps negative attention counts before displaying the badge and breakdown', () => {
  const html = renderToStaticMarkup(
    <LeadAttention counts={{ review: -1, missing: 2, safe: -3, booked: 0 }} />,
  );
  expect(html).toContain('2 to fix</span>');
  expect(html).toContain('2 missing notes');
  expect(html).not.toContain('review note');
  expect(html).not.toContain('safe note');
});

it('falls back to UTC for dates and hours when the stored timezone is invalid', () => {
  expect(people([base], undefined, 'Invalid/Zone')).toBe(people([base]));
});

it('orders events and chips by the latest person met, then date, with Unsorted last', () => {
  const evs = [
    { id: 'u', name: 'Unsorted', eventDate: null },
    { id: 'dated', name: 'Dated', eventDate: '2026-12-07' },
    { id: 'hire', name: 'Plant Hire Expo', eventDate: null },
    { id: 'empty', name: 'Empty', eventDate: '2026-12-01' },
  ];
  const leads = [
    lead('1', { eventId: 'hire', registeredAt: Date.parse('2026-12-09T10:00:00Z') }),
    lead('2', { eventId: 'u', registeredAt: Date.parse('2026-12-09T11:00:00Z') }),
    lead('3', { eventId: 'dated', registeredAt: Date.parse('2026-12-03T10:00:00Z') }),
  ];
  expect(newestEventsFirst(evs, leads).map(({ id }) => id)).toEqual([
    'hire',
    'dated',
    'empty',
    'u',
  ]);
  expect(eventSections(leads, evs).map(({ id }) => id)).toEqual(['hire', 'dated', 'u']);
  const html = renderToStaticMarkup(
    <PeopleView
      leads={leads}
      events={evs}
      state={{ search: '', chip: 'all', open: {}, expanded: {} }}
      onChange={() => {}}
    />,
  );
  expect(html).toMatch(/Plant Hire Expo.*Dated.*Empty.*Unsorted/);
});

it('buckets many leads of one event without losing any', () => {
  const many = Array.from({ length: 50 }, (_, i) => lead(`b${i}`, { eventId: 'event' }));
  const [section] = eventSections(
    many,
    events.map(({ id, name, event_date }) => ({ id, name, eventDate: event_date })),
  );
  expect(section?.leads).toHaveLength(50);
});

it('opens No contact by URL and combines it with search, event and status', async () => {
  const { parsePeopleNav, peopleQuery } = await import('@/app/(app)/people/next-contact');
  const eventId = '354ef36d-108a-4bf7-9a34-c204c2997751';
  const nav = parsePeopleNav({ from: 'people', filter: 'no-contact' });
  expect(nav).toEqual({ chip: 'all', noContact: true });
  expect(peopleQuery(nav!)).toBe('filter=no-contact');

  const scoped = parsePeopleNav({
    from: 'people',
    filter: 'waiting',
    event: eventId,
    noContact: '1',
  });
  expect(scoped).toEqual({ chip: 'waiting', scope: eventId, noContact: true });
  const html = view(
    [
      lead('match', { noContact: true, eventId }),
      lead('unreachable', { noContact: true, eventId }),
      lead('contacted', { noContact: false, eventId }),
      lead('other-event', { noContact: true }),
      lead('other-status', { noContact: true, eventId, group: 'hot' }),
    ],
    { ...scoped!, search: 'match' },
  );
  expect(html).toMatch(/aria-pressed="true"[^>]*>No contact · 1/);
  expect(html).toContain('lead-match');
  expect(html.split('No other matches.')[0]).not.toContain('lead-unreachable');
  for (const id of ['contacted', 'other-event', 'other-status'])
    expect(html).not.toContain('lead-' + id);
});
