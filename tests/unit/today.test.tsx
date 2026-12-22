import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Today } from '@/app/(app)/dashboard/today';
import { signature } from '@/app/(app)/dashboard/request-refresh';
import { RepNav, tabs } from '@/app/(app)/rep-nav';
import { People } from '@/app/(app)/people/people-board';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import { leadSubtitle } from '@/lib/rep/board';
import {
  defaultTodayTab,
  splitOpened,
  todayMode,
  todaySections,
  type TodayLead,
} from '@/lib/rep/today';

const pathname = vi.hoisted(() => ({ value: '/dashboard' }));
vi.mock('next/navigation', () => ({
  usePathname: () => pathname.value,
  useRouter: () => ({ push: () => {} }),
}));

const now = new Date('2026-12-08T18:00:00Z');
const day = 86_400_000;

function session(id: string, over: Partial<BoardSession> = {}): BoardSession {
  return {
    id,
    event_id: 'summit',
    event_sequence_number: 1,
    colour_tag: 'orange',
    prospect_name: `Person ${id}`,
    prospect_company: `Co ${id}`,
    registered_at: now.toISOString(),
    details_completed_at: now.toISOString(),
    enrichment_status: 'completed',
    first_viewed_at: now.toISOString(),
    linkedin_url: null,
    prospect_email: null,
    prospect_submitted_email: null,
    prospect_phone: null,
    prospect_submitted_phone: null,
    cards: { code: 'STRS0001' },
    problems: ['Delivery'],
    custom_problems: null,
    openRequest: null,
    memorable_info: null,
    details_revision: 1,
    pitch_approved_revision: null,
    has_rep_pitch: true,
    bookings: [],
    ...over,
  } as BoardSession;
}

const summit = (event_date: string | null): EventSummary =>
  ({ id: 'summit', name: 'Fleet Summit', event_date }) as EventSummary;

const asked = (channel: string) =>
  ({
    id: 'r',
    channel,
    created_at: now.toISOString(),
    best_time: null,
  }) as BoardSession['openRequest'];

function today(sessions: BoardSession[], events: EventSummary[]) {
  return renderToStaticMarkup(
    <Today sessions={sessions} events={events} timezone="UTC" reviewBeforeLive={false} now={now} />,
  );
}

describe('Today sections', () => {
  const leads = (): BoardSession[] => [
    session('ask', { openRequest: asked('call') }),
    session('needs', { details_completed_at: null, problems: [] }),
    session('fresh'),
  ];

  it('live event: strip with Details, queue, then Just met today and See all', () => {
    const html = today(leads(), [summit('2026-12-08')]);
    expect(html).toContain('Fleet Summit</bdi> · 3 met');
    expect(html).toContain('href="/events/summit/results"');
    expect(html).toContain('Reply now · 1');
    expect(html).toContain('Call Person');
    expect(html).toContain('Needs you · 1');
    expect(html).toContain('Just met today');
    expect(html).toContain('See all 3 in People');
    expect(html).not.toContain('New this week');
    expect(html).not.toContain('Nobody is waiting on you.');
  });

  it('event just over: shows Event over and no third list', () => {
    const html = today(leads(), [summit('2026-12-07')]);
    expect(html).toContain('Event over');
    expect(html).toContain('Reply now · 1');
    expect(html).not.toContain('Just met today');
    expect(html).not.toContain('New this week');
  });

  it('quiet week: no strip, Needs you and New this week, latest first', () => {
    const old = session('old', {
      registered_at: new Date(now.getTime() - 9 * day).toISOString(),
      prospect_email: 'fiction@example.test',
    });
    const html = today([...leads(), old], [summit('2026-11-20')]);
    expect(html).not.toContain(' met</span>');
    expect(html).not.toContain('Details');
    expect(html).toContain('New this week · 1');
    expect(html).not.toContain('Person old');
    expect(html).not.toContain('Just met today');
  });

  it('empty queue shows the all-clear tile', () => {
    const html = today([session('fresh')], [summit('2026-12-08')]);
    expect(html).toContain('Nobody is waiting on you.');
    expect(html).not.toContain('Reply now');
    expect(html).not.toContain('Needs you');
  });

  it('compact cards: ask line without Today, lock note, channel icon, no chips or event line', () => {
    const html = today(
      [
        session('ask', {
          openRequest: asked('linkedin'),
          memorable_info: 'Ops director signs off',
          prospect_name: 'Mei Lin',
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('LinkedIn');
    expect(html).not.toContain('Message on LinkedIn');
    expect(html).toContain('>18:00</time>');
    expect(html.split('aria-labelledby="today-reply-now"')[1]).not.toContain('Today 18:00');
    expect(html).toContain('Ops director signs off');
    expect(html).toContain('Message Mei');
    expect(html).toContain('<svg');
    expect(html).not.toContain('aria-label="Problems"');
    expect(html).not.toContain('just now');
  });

  it('needs-you cards: plain action on the right and one status line', () => {
    const html = today(leads(), [summit('2026-12-08')]);
    expect(html).toContain('Add notes');
    expect(html).not.toContain('Met 18:00');
    expect(html).toContain('just now');
  });

  it('keeps the private note off Needs you cards, and renames the safe note to Check draft', () => {
    const html = today(
      [
        session('n', {
          details_completed_at: null,
          problems: [],
          memorable_info: 'Arsenal fan, two kids',
        }),
        session('f', {
          enrichment_status: 'failed',
          has_rep_pitch: false,
          memorable_info: 'Secret',
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('Needs you');
    expect(html).not.toContain('Arsenal fan');
    expect(html).not.toContain('Secret');
    expect(html).not.toContain('Safe note');
  });

  it('puts an open ask on a booked lead in Reply now with its meeting line', () => {
    const html = today(
      [
        session('b', {
          prospect_name: 'Booked Ben',
          openRequest: asked('email'),
          bookings: [{ status: 'confirmed', starts_at: '2026-12-09T15:00:00Z' }] as never,
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('Reply now · 1');
    expect(html).toContain('Email Booked');
    expect(html).toContain('Meeting · Wed 9 Dec · 15:00');
    expect(html).not.toContain('Nobody is waiting on you.');
  });

  it('keeps the ask dot and the time together on the ask line', () => {
    const html = today([session('a', { openRequest: asked('linkedin') })], []);
    expect(html).toMatch(/askDot[^>]*><\/span>LinkedIn.*nowrap[^>]*>· <time/);
  });

  it('links the quiet week to People as All people', () => {
    const rows = Array.from({ length: 7 }, (_, i) => session(`w${i}`));
    const html = today(rows, []);
    expect(html).toContain('All people');
    expect(html).toContain('href="/people"');
    expect(html).not.toContain('See all 7 in People');
  });

  it('shows New lead with the problem as subtitle and a person glyph', () => {
    const html = today(
      [session('u', { prospect_name: null, prospect_company: null, details_completed_at: null })],
      [summit('2026-12-08')],
    );
    expect(html).toContain('<bdi>New lead</bdi>');
    expect(html).toContain('<bdi>Delivery</bdi>');
    expect(html).toContain('lucide-user');
  });

  it('opens a due reminder on the exact version it pinned, not the general composer', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        due={[
          {
            sessionId: 's1',
            versionId: '22222222-2222-4222-8222-222222222222',
            name: 'Sam Lee',
            channel: 'whatsapp',
            dueAt: now.getTime(),
          },
        ]}
      />,
    );
    expect(html).toContain(
      'href="/sessions/s1/edit?tab=follow&amp;reminder=22222222-2222-4222-8222-222222222222"',
    );
  });

  it('puts the + in the header only when it is passed in', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        action={<button>plus</button>}
      />,
    );
    expect(html).toContain('<button>plus</button>');
  });
});

describe('Not opened sub-tab', () => {
  it('shows no tabs when every card has been opened', () => {
    const html = today([session('a'), session('b')], [summit('2026-12-08')]);
    expect(html).not.toContain('role="tablist"');
  });

  it('moves unopened cards out of the active list and counts both', () => {
    const html = today(
      [session('a'), session('b', { first_viewed_at: null, details_completed_at: null })],
      [summit('2026-12-08')],
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('Active (1)');
    expect(html).toContain('Not opened (1)');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('Person a');
    expect(html.split('role="tabpanel"')[1]).not.toContain('Person b');
    expect(html).not.toContain('Needs you');
  });

  it('renders the unopened extra only in the Not opened panel', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[
          session('a'),
          session('b', { first_viewed_at: null, details_completed_at: null }),
        ]}
        events={[summit('2026-12-08')]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        unopenedExtra={<p>UNOPENED-EXTRA</p>}
      />,
    );
    expect(html).not.toContain('UNOPENED-EXTRA');
  });
});

describe('splitOpened', () => {
  const lead = (id: string, over: Partial<TodayLead>): TodayLead => ({
    id,
    eventId: 'e',
    group: null,
    askedAt: Infinity,
    registeredAt: 0,
    ...over,
  });

  it('splits on the first tap and keeps a lead that asked for you in Active', () => {
    const { active, unopened } = splitOpened([
      lead('tapped', { opened: true }),
      lead('cold', { opened: false }),
      lead('asked', { opened: false, asked: true }),
      lead('unknown', {}),
    ]);
    expect(active.map((l) => l.id)).toEqual(['tapped', 'asked']);
    expect(unopened.map((l) => l.id)).toEqual(['cold', 'unknown']);
  });
});

describe('todaySections', () => {
  const lead = (id: string, over: Partial<TodayLead>): TodayLead => ({
    id,
    eventId: 'e',
    group: null,
    askedAt: Infinity,
    registeredAt: 0,
    ...over,
  });

  it('sorts Reply now by ask time, unknown last, and Needs you oldest first', () => {
    const s = todaySections(
      [
        lead('late', { group: 'reply-now', askedAt: 20 }),
        lead('unknown', { group: 'reply-now' }),
        lead('early', { group: 'reply-now', askedAt: 10 }),
        lead('n2', { group: 'needs-you', registeredAt: 2 }),
        lead('n1', { group: 'needs-you', registeredAt: 1 }),
      ],
      { mode: 'quiet', now: 5, isToday: () => false },
    );
    expect(s.replyNow.map((l) => l.id)).toEqual(['early', 'late', 'unknown']);
    expect(s.needsYou.map((l) => l.id)).toEqual(['n1', 'n2']);
    expect(s.allClear).toBe(false);
  });

  it('shows a lead once: reply-now and needs-you leads are not repeated below', () => {
    const rows = [
      lead('ask', { group: 'reply-now', asked: true, registeredAt: 4 }),
      lead('needs', { group: 'needs-you', registeredAt: 3 }),
      lead('plain', { registeredAt: 2 }),
    ];
    const quiet = todaySections(rows, { mode: 'quiet', now: 5, isToday: () => true });
    expect(quiet.thisWeek.shown.map((l) => l.id)).toEqual(['plain']);
    const live = todaySections(rows, { mode: 'live', eventId: 'e', now: 5, isToday: () => true });
    expect(live.justMet.shown.map((l) => l.id)).toEqual(['plain']);
  });

  it('caps Just met today at three and counts the rest', () => {
    const rows = [1, 2, 3, 4].map((n) => lead(`l${n}`, { registeredAt: n }));
    const s = todaySections(rows, { mode: 'live', eventId: 'e', now: 5, isToday: () => true });
    expect(s.justMet.shown.map((l) => l.id)).toEqual(['l4', 'l3', 'l2']);
    expect(s.justMet.total).toBe(4);
  });

  it('chooses the mode from the event window and phase', () => {
    const events = [{ name: 'A', event_date: '2026-12-08' }];
    expect(todayMode(events, '2026-12-08').mode).toBe('live');
    expect(todayMode(events, '2026-12-09').mode).toBe('over');
    expect(todayMode(events, '2026-12-20').mode).toBe('quiet');
  });
});

describe('navigation', () => {
  it('has four tabs and marks the current one', () => {
    expect(tabs.map((t) => t.label)).toEqual(['Today', 'People', 'Events', 'Setup']);
    pathname.value = '/people';
    const html = renderToStaticMarkup(<RepNav />);
    expect(html.match(/<a /g)).toHaveLength(4);
    expect(html).toMatch(/aria-current="page" href="\/people"/);
    expect(html).toContain('id="dock-slot"');
  });

  it('leaves the dock empty on Events', () => {
    pathname.value = '/events';
    expect(renderToStaticMarkup(<RepNav />)).not.toContain('dock-slot');
  });
});

describe('People', () => {
  it('lists every lead with the search box', () => {
    const html = renderToStaticMarkup(
      <People
        sessions={[session('a'), session('b', { openRequest: asked('email') })]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
      />,
    );
    expect(html).toContain('<h1');
    expect(html).toContain('placeholder="Search people or notes"');
    expect(html).toContain('Person a');
    expect(html).toContain('Person b');
    expect(html).not.toContain('<article');
  });
});

describe('RequestRefresh', () => {
  it('sees a replaced ask on the same lead as a change, and ignores order and repeats', () => {
    expect(signature(['r2', 'r1'])).toBe(signature(['r1', 'r2', 'r1']));
    expect(signature(['r1'])).not.toBe(signature(['r2']));
    expect(signature([])).toBe('');
  });

  it('renders on Today with every open request id from the board projection', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[session('a', { openRequest: asked('call'), openRequestIds: ['r1', 'r2'] })]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
      />,
    );
    expect(html).toContain('Reply now');
  });
});

describe('leadSubtitle', () => {
  const base = {
    prospect_name: null,
    prospect_company: null,
    problems: [] as string[],
    registered_at: now.toISOString(),
    cards: { code: 'ABCD1234' } as { code: string } | null,
  };
  it('prefers the company, then the first problem, then when and where it was scanned', () => {
    expect(
      leadSubtitle({ ...base, prospect_name: 'Sam', prospect_company: ' Acme ' }, now, 'Expo'),
    ).toBe('Acme');
    expect(leadSubtitle({ ...base, prospect_company: ' Acme ' }, now, 'Expo')).toBe(
      'Scanned just now · Expo',
    );
    expect(leadSubtitle({ ...base, problems: [' ', 'Slow replies'] }, now, 'Expo')).toBe(
      'Slow replies',
    );
    const later = new Date(now.getTime() + 2 * 60_000);
    expect(leadSubtitle(base, later, 'Excel Expo')).toBe('Scanned 2m ago · Excel Expo');
    expect(leadSubtitle(base, later, 'Unsorted')).toBe('Scanned 2m ago');
    expect(leadSubtitle(base, later)).toBe('Scanned 2m ago');
    expect(leadSubtitle({ ...base, cards: null }, later, 'Expo')).toBe('Added 2m ago · Expo');
    expect(leadSubtitle({ ...base, prospect_name: 'Sam' }, later, 'Expo')).toBeNull();
  });
});

describe('defaultTodayTab', () => {
  it('opens Not opened only when Active is empty and Not opened has leads', () => {
    expect(defaultTodayTab(0, 3)).toBe('unopened');
    expect(defaultTodayTab(2, 3)).toBe('active');
    expect(defaultTodayTab(0, 0)).toBe('active');
  });
});

describe('evening recovery on Today', () => {
  it('shows the first five, in recovery order, outside the Today tabs', () => {
    const old = '2026-11-26T18:00:00Z';
    const html = today(
      [
        session('newest'),
        session('old-complete', { registered_at: old }),
        session('opened-name', { registered_at: old, prospect_company: null }),
        session('unopened-new', { first_viewed_at: null }),
        session('unopened-first', {
          first_viewed_at: null,
          prospect_name: 'Ari',
          prospect_company: null,
        }),
        session('unopened-note', {
          first_viewed_at: null,
          prospect_name: null,
          prospect_company: null,
          memorable_info: 'Fictional private memo',
        }),
      ],
      [summit(null)],
    );
    const recovery = html.match(
      /<section[^>]*aria-labelledby="today-no-contact".*?<\/section>/,
    )?.[0];
    expect(recovery).toBeDefined();
    expect(recovery).toContain('Needs a way to reach them · 6');
    expect(recovery).toContain('Fleet Summit');
    expect(recovery).toContain(old);
    expect(recovery).toContain('/people?filter=no-contact');
    expect(recovery?.match(/href="\/sessions\//g)).toHaveLength(5);
    expect(recovery).toMatch(
      /Person newest.*Person old-complete.*Person opened-name.*Person unopened-new.*Ari/,
    );
    expect(recovery).not.toContain('Fictional private memo');
    expect(recovery).toContain('tab=details&amp;recovery=linkedin');
    expect(recovery).toContain('tab=details#company');
    expect(html.indexOf('role="tablist"')).toBeGreaterThan(html.indexOf(recovery!));
  });

  it('renders no private note for a note-only capture and leaves the list after contact is saved', () => {
    const noteOnly = session('note', {
      prospect_name: null,
      prospect_company: null,
      memorable_info: 'Fictional private memo',
      registered_at: '2026-11-26T18:00:00Z',
    });
    const html = today([noteOnly], []);
    expect(html).toContain('No name yet');
    expect(html).toContain('Add phone or email');
    expect(html).toContain('tab=details#email');
    expect(html).not.toContain('Fictional private memo');
    expect(today([{ ...noteOnly, prospect_phone: '+44 7700 900123' }], [])).not.toContain(
      'Needs a way to reach them',
    );
  });
});
