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
  todayQueue,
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
    session('needs', {
      details_completed_at: null,
      problems: [],
      prospect_email: 'notes@example.test',
    }),
    session('fresh', { prospect_email: 'fresh@example.test' }),
  ];

  it('live event links to results and People, with the reply first', () => {
    const html = today(leads(), [summit('2026-12-08')]);
    expect(html).toMatch(/aria-haspopup="dialog"[^>]*>.*<bdi>Fleet Summit<\/bdi>/);
    expect(html).toContain('3 met');
    expect(html).toContain('href="/events/summit/results"');
    expect(html).toMatch(/Next up.*Reply now/);
    expect(html).toContain('Call Person');
    expect(html).toContain('Needs you · 1');
    expect(html).toContain('Just met today');
    expect(html).toContain('See all 3 in People');
    expect(html).not.toContain('New this week');
    expect(html).not.toContain('All clear');
  });

  it('event just over: shows Event over and no third list', () => {
    const html = today(leads(), [summit('2026-12-07')]);
    expect(html).toContain('Event over');
    expect(html).toMatch(/Next up.*Reply now/);
    expect(html).not.toContain('Just met today');
    expect(html).not.toContain('New this week');
  });

  it('quiet week keeps Needs you and New this week, and archives older people', () => {
    const old = session('old', {
      registered_at: new Date(now.getTime() - 9 * day).toISOString(),
      prospect_email: 'fiction@example.test',
    });
    const html = today([...leads(), old], [summit('2026-11-20')]);
    expect(html).toContain('No event today');
    expect(html).toContain('3 met');
    expect(html).toContain('href="/events/summit/results"');
    expect(html).toContain('New this week · 1');
    expect(html).not.toContain('Person old');
    expect(html).not.toContain('Just met today');
  });

  it('empty queue shows the all-clear tile', () => {
    const html = today(
      [session('fresh', { prospect_email: 'fresh@example.test' })],
      [summit('2026-12-08')],
    );
    expect(html).toContain('All clear');
    expect(html).not.toContain('Next up');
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
    expect(html.split('aria-labelledby="today-next-up"')[1]).not.toContain('Today 18:00');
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
          prospect_email: 'notes@example.test',
        }),
        session('f', {
          enrichment_status: 'failed',
          has_rep_pitch: false,
          memorable_info: 'Secret',
          prospect_email: 'review@example.test',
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
    expect(html).toMatch(/Next up.*Reply now/);
    expect(html).toContain('Email Booked');
    expect(html).toContain('Meeting · Wed 9 Dec · 15:00');
    expect(html).not.toContain('All clear');
  });

  it('keeps the ask dot and the time together on the ask line', () => {
    const html = today([session('a', { openRequest: asked('linkedin') })], []);
    expect(html).toMatch(/askDot[^>]*><\/span>Asked for you · LinkedIn.*nowrap[^>]*>· <time/);
  });

  it('links the quiet week to People as All people', () => {
    const rows = Array.from({ length: 7 }, (_, i) => session(`w${i}`));
    const html = today(rows, []);
    expect(html).toContain('All people');
    expect(html).toContain('href="/people"');
    expect(html).not.toContain('See all 7 in People');
  });

  it('promotes New lead with the problem as subtitle', () => {
    const html = today(
      [
        session('u', {
          prospect_name: null,
          prospect_company: null,
          prospect_email: 'fiction@example.test',
          enrichment_status: 'failed',
          has_rep_pitch: false,
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('<bdi>New lead</bdi>');
    expect(html).toContain('<bdi>Delivery</bdi>');
    expect(html).toMatch(/Next up.*<bdi>New lead<\/bdi>.*<bdi>Delivery<\/bdi>/);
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

  it('puts working setup and QR entry points in the header and links to event creation', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        setupWarnings={['Email alerts off']}
      />,
    );
    expect(html).toContain('aria-label="Setup. Email alerts off" href="/settings"');
    expect(html).toContain('aria-label="My QR" aria-haspopup="dialog"');
    expect(html).toContain('href="/events">All events');
    expect(html).toContain('href="/events/new">Start new event');
  });
});

describe('Not opened sub-tab', () => {
  it('shows no tabs when every card has been opened', () => {
    const html = today([session('a'), session('b')], [summit('2026-12-08')]);
    expect(html).not.toContain('role="tablist"');
  });

  it('moves unopened cards out of the active list and counts both', () => {
    const html = today(
      [
        session('a', { prospect_email: 'a@example.test' }),
        session('b', {
          first_viewed_at: null,
          details_completed_at: null,
          prospect_email: 'b@example.test',
        }),
      ],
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

  it('sorts Reply now by ask time, unknown last, and Needs you newest first', () => {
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
    expect(s.needsYou.map((l) => l.id)).toEqual(['n2', 'n1']);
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

describe('Today queue', () => {
  it('counts distinct people and takes the first person from the most urgent group', () => {
    const ids = (...values: string[]) => values.map((id) => ({ id }));
    const groups = {
      reply: ids('reply'),
      due: ids('reply', 'due'),
      needs: ids('due', 'needs'),
      recovery: ids('reply', 'needs', 'recovery'),
    };
    expect(todayQueue(groups)).toMatchObject({ count: 4, next: { id: 'reply', reason: 'reply' } });
    expect(todayQueue({ ...groups, reply: [] }).next?.reason).toBe('due');
    expect(todayQueue({ ...groups, reply: [], due: [] }).next?.reason).toBe('recovery');
    expect(todayQueue({ ...groups, reply: [], due: [], needs: [] }).next?.reason).toBe('recovery');
    expect(todayQueue({ reply: [], due: [], needs: [], recovery: [] })).toMatchObject({
      count: 0,
      next: undefined,
    });
  });

  it('excludes dropped leads from work unless they have an open ask', () => {
    const dropped = session('dropped', { followup_outcome: 'dropped', details_completed_at: null });
    const html = renderToStaticMarkup(
      <Today
        sessions={[dropped]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        due={[
          {
            sessionId: dropped.id,
            versionId: 'draft',
            name: 'Person dropped',
            channel: 'email',
            dueAt: now.getTime(),
          },
        ]}
      />,
    );
    expect(html).toContain('All clear');
    expect(html).not.toMatch(/Next up|Needs you|Needs a way to reach them|reminder=draft/);
    expect(today([{ ...dropped, openRequest: asked('email') }], [])).toMatch(/Next up.*Reply now/);
  });

  it('puts no-contact leads ahead of notes, opened first and then newest, once per person', () => {
    const html = today(
      [
        session('cold', { first_viewed_at: null, details_completed_at: null }),
        session('opened older', {
          registered_at: '2026-12-07T16:00:00Z',
          details_completed_at: null,
        }),
        session('opened newer', { prospect_company: null, details_completed_at: null }),
        session('notes', {
          prospect_email: 'notes@example.test',
          problems: [],
          details_completed_at: null,
        }),
      ],
      [],
    );
    expect(html).toMatch(/Next up.*Person opened newer/);
    expect(html).toMatch(/Needs a way to reach them · 2.*Person opened older.*Person cold/);
    expect(html).toContain('Needs you · 1');
    for (const name of ['cold', 'opened older', 'opened newer', 'notes']) {
      expect(html.split(`<bdi>Person ${name}</bdi>`)).toHaveLength(2);
    }
  });

  it('shows a meeting and the problem on a booked reply hero', () => {
    const html = today(
      [
        session('booked', {
          openRequest: asked('email'),
          bookings: [{ status: 'confirmed', starts_at: '2026-12-09T15:00:00Z' }] as never,
        }),
      ],
      [],
    );
    expect(html).toMatch(/Next up.*Delivery.*Meeting · Wed 9 Dec · 15:00/);
  });

  it('shows the top priority person once and keeps their reminder reachable', () => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[session('urgent', { openRequest: asked('email') })]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        due={[
          {
            sessionId: 'urgent',
            versionId: 'draft',
            name: 'Person urgent',
            channel: 'email',
            dueAt: now.getTime(),
          },
        ]}
      />,
    );
    expect(html.match(/<bdi>Person urgent<\/bdi>/g)).toHaveLength(1);
    expect(html).toMatch(/Next up.*Person urgent.*reminder=draft/);
  });

  it.each([true, false])('keeps due reminders visible when Active is %s', (opened) => {
    const html = renderToStaticMarkup(
      <Today
        sessions={[
          session('urgent', { first_viewed_at: opened ? now.toISOString() : null }),
          session('cold', { first_viewed_at: null }),
        ]}
        events={[]}
        timezone="UTC"
        reviewBeforeLive={false}
        now={now}
        due={[
          {
            sessionId: 'urgent',
            versionId: 'earlier',
            name: 'Person urgent',
            channel: 'email',
            dueAt: now.getTime() - 10,
          },
          {
            sessionId: 'cold',
            versionId: 'draft',
            name: 'Person cold',
            channel: 'email',
            dueAt: now.getTime(),
          },
        ]}
      />,
    );
    expect(html).toMatch(
      opened ? /aria-selected="true"[^>]*>Active/ : /aria-selected="true"[^>]*>Not opened/,
    );
    expect(html.split('role="tablist"')[0]).toContain('Follow up due · 1');
    expect(html.split('role="tablist"')[0]).toContain('reminder=draft');
    expect(html).toMatch(/Next up.*Person urgent.*reminder=earlier/);
  });

  it('renders supported counts and isolates multilingual or very long names', () => {
    const names = ['王小明', 'محمد مثال', 'Alexandria'.repeat(20)];
    const sessions = Array.from({ length: 105 }, (_, index) =>
      session(`fictional-${index}`, {
        prospect_name: names[index] ?? null,
        registered_at: new Date(now.getTime() - index * 1000).toISOString(),
        ...(index === 0 ? { openRequest: asked('email') } : {}),
      }),
    );
    const html = today(sessions, [summit('2026-12-08')]);
    expect(html).toContain('105 met');
    expect(html).toMatch(/105 <\/span>waiting on you/);
    for (const name of names) expect(html).toContain(`<bdi>${name}</bdi>`);
  });

  it('only offers direct call when a saved number is usable and phone is enabled', () => {
    const sessions = [
      session('call', { openRequest: asked('email'), prospect_phone: '+447700900123' }),
    ];
    const screen = (phoneOff: boolean) =>
      renderToStaticMarkup(
        <Today
          sessions={sessions}
          events={[]}
          timezone="UTC"
          reviewBeforeLive={false}
          now={now}
          phoneOff={phoneOff}
        />,
      );
    expect(screen(false)).toContain('href="tel:+447700900123"');
    expect(screen(true)).not.toContain('href="tel:');
    expect(screen(true)).toContain('Email Person');
  });
});

describe('navigation', () => {
  it('has Today, New lead and People and marks the current page', () => {
    expect(tabs.map((t) => t.label)).toEqual(['Today', 'People']);
    pathname.value = '/people';
    const html = renderToStaticMarkup(<RepNav />);
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toMatch(/aria-current="page" href="\/people"/);
    expect(html).toMatch(/Today.*aria-label="New lead".*People/);
  });

  it('keeps New lead on Events and hides the full dock on sessions', () => {
    pathname.value = '/events';
    expect(renderToStaticMarkup(<RepNav />)).toContain('aria-label="New lead"');
    pathname.value = '/sessions/fictional/edit';
    expect(renderToStaticMarkup(<RepNav />)).toBe('');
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
  it('shows one recovery hero and five more in recovery order, with the People filter', () => {
    const old = '2026-11-26T18:00:00Z';
    const html = today(
      [
        session('newest'),
        session('old-complete', { registered_at: '2026-11-27T18:00:00Z' }),
        session('opened-name', { registered_at: old, prospect_company: null }),
        session('unopened-new', { first_viewed_at: null }),
        session('unopened-first', {
          first_viewed_at: null,
          prospect_name: 'Ari',
          registered_at: '2026-12-08T17:59:00Z',
          prospect_company: null,
        }),
        session('unopened-note', {
          first_viewed_at: null,
          registered_at: '2026-12-08T17:58:00Z',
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
    expect(recovery).toContain('Needs a way to reach them · 5');
    expect(html).toMatch(/Next up.*Person newest/);
    expect(recovery).not.toContain('Person newest');
    expect(recovery).toContain('Fleet Summit');
    expect(recovery).toContain(old);
    expect(recovery).toContain('/people?filter=no-contact');
    expect(recovery?.match(/href="\/sessions\//g)).toHaveLength(5);
    expect(recovery).toMatch(
      /Person old-complete.*Person opened-name.*Person unopened-new.*Ari.*No name yet/,
    );
    expect(recovery).not.toContain('Fictional private memo');
    expect(recovery).toContain('tab=details&amp;recovery=linkedin');
    expect(recovery).toContain('tab=details#company');
    expect(html.indexOf('role="tabpanel"')).toBeLessThan(html.indexOf(recovery!));
  });

  it('renders no private note for a note-only capture and leaves the list after contact is saved', () => {
    const noteOnly = session('note', {
      problems: [],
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
