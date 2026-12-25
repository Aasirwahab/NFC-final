import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Today } from '@/app/(app)/dashboard/today';
import { signature } from '@/app/(app)/dashboard/request-refresh';
import { RepNav, tabs } from '@/app/(app)/rep-nav';
import { People } from '@/app/(app)/people/people-board';
import type { BoardSession, EventSummary } from '@/lib/db/rep';
import { leadSubtitle } from '@/lib/rep/board';
import {
  todayMode,
  todaySections,
  openedNotBooked,
  cameBackToPage,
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

  it('live event links to its details, with the reply first', () => {
    const html = today(leads(), [summit('2026-12-08')]);
    expect(html).toMatch(/aria-haspopup="dialog"[^>]*>.*<bdi>Fleet Summit<\/bdi>/);
    expect(html).toContain('3 met');
    expect(html).toContain('href="/events/summit/results"');
    expect(html).toMatch(/Next up.*Asked for a call/);
    expect(html).toContain('Call Person');
    expect(html).toContain('Add what you talked about');
    expect(html).toContain('Person fresh');
    expect(html.match(/role="tabpanel"/g)).toHaveLength(1);
    expect(html).not.toContain('New this week');
    expect(html).not.toContain('All clear');
  });

  it('event just over: shows Event over and no third list', () => {
    const html = today(leads(), [summit('2026-12-07')]);
    expect(html).toContain('Event over');
    expect(html).toMatch(/Next up.*Asked for a call/);
    expect(html).not.toContain('Just met today');
    expect(html).not.toContain('New this week');
  });

  it('quiet week keeps work and recent people, and archives older people', () => {
    const old = session('old', {
      registered_at: new Date(now.getTime() - 9 * day).toISOString(),
      prospect_email: 'fiction@example.test',
    });
    const html = today([...leads(), old], [summit('2026-11-20')]);
    expect(html).toContain('No event today');
    expect(html).toContain('3 met');
    expect(html).toContain('href="/events/summit/results"');
    expect(html).toContain('Person fresh');
    expect(html).not.toContain('Person old');
    expect(html).not.toContain('Just met today');
  });

  it('empty queue shows the all-clear tile', () => {
    const html = today(
      [
        session('fresh', {
          prospect_email: 'fresh@example.test',
          followup_sent_at: now.toISOString(),
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('All clear');
    expect(html).not.toContain('Next up');
    expect(html).not.toContain('Reply now');
  });

  it('compact hero links to the reply and keeps the private note on the lead', () => {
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
    expect(html).toContain('Asked for LinkedIn');
    expect(html).not.toContain('Ops director signs off');
    expect(html).toContain('/sessions/ask/edit?tab=follow');
    expect(html).toContain('Message Mei');
    expect(html).toContain('<svg');
    expect(html).not.toContain('aria-label="Problems"');
    expect(html).not.toContain('just now');
  });

  it('needs-you cards: plain action on the right and one status line', () => {
    const html = today(leads(), [summit('2026-12-08')]);
    expect(html).toContain('Add what you talked about');
    expect(html).toContain('/sessions/needs/edit?tab=details');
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
    expect(html).toContain('To do');
    expect(html).not.toContain('Arsenal fan');
    expect(html).not.toContain('Secret');
    expect(html).not.toContain('Safe note');
  });

  it('keeps a booked lead’s open ask at the top', () => {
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
    expect(html).toMatch(/Next up.*Asked for an email/);
    expect(html).toContain('Email Booked');
    expect(html).toContain('/sessions/b/edit?tab=follow');
    expect(html).not.toContain('All clear');
  });

  it('shows the replies row only for requests beyond the hero', () => {
    const one = session('a', { openRequest: asked('linkedin') });
    const two = session('b', { openRequest: asked('call'), openRequestIds: ['1', '2'] });
    expect(today([one], [])).not.toContain('replies waiting');
    const html = today([one, two], []);
    expect(html).toMatch(/2 replies waiting.*Next up.*Person a.*Person b.*Asked for a call.*18:00/);
  });

  it('shows five rows then the remaining people behind See all', () => {
    const rows = Array.from({ length: 9 }, (_, i) =>
      session(`w${i}`, { prospect_email: 'x@example.test' }),
    );
    const html = today(rows, []);
    const [first = '', overflow = ''] = html.split('See all');
    expect(first.match(/class="_todayWorkRow/g)).toHaveLength(5);
    expect(overflow.match(/class="_todayWorkRow/g)).toHaveLength(3);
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
        sessions={[session('s1')]}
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

describe('To do and Done', () => {
  const contact = (id: string) => ({ prospect_email: `${id}@example.test` });

  it('counts an unsent follow-up as work and offers to write it', () => {
    const html = today([session('a', contact('a'))], [summit('2026-12-08')]);
    expect(html).toMatch(/Next up.*Person a.*Delivery.*Write to Person/);
    expect(html).toContain('waiting on you');
    expect(html).toContain('Nothing else to do.');
  });

  it('puts sent, booked and dropped people under Done, opened or not', () => {
    const html = today(
      [
        session('todo', contact('todo')),
        session('second', { ...contact('second'), first_viewed_at: null }),
        session('sent', {
          ...contact('sent'),
          first_viewed_at: null,
          followup_sent_at: now.toISOString(),
        }),
        session('dropped', { ...contact('dropped'), followup_outcome: 'dropped' }),
        session('booked', {
          ...contact('booked'),
          bookings: [{ status: 'confirmed', starts_at: '2026-12-09T15:00:00Z' }] as never,
        }),
      ],
      [summit('2026-12-08')],
    );
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/aria-selected="true"[^>]*>To do</);
    const list = html.split('role="tabpanel"')[1] ?? '';
    expect(list).toContain('Person second');
    expect(list).not.toMatch(/Person (sent|dropped|booked)/);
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

it('does not ask the rep to write to someone Autopilot has planned', () => {
  const sessions = [
    session('planned', { prospect_name: 'Tom Example', prospect_email: 'tom@example.com' }),
    session('manual', { prospect_name: 'June Example', prospect_email: 'june@example.com' }),
  ];
  sessions[0]!.bookingOpenedAt = new Date(now.getTime() - 3_600_000).toISOString();
  const html = renderToStaticMarkup(
    <Today
      sessions={sessions}
      events={[]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
      autopilotPlanned={['planned']}
    />,
  );
  expect(html).toContain('Write to June');
  expect(html).not.toContain('Write to Tom');
});

describe('Today queue', () => {
  it('counts distinct people and takes the first person from the most urgent group', () => {
    const ids = (...values: string[]) => values.map((id) => ({ id }));
    const groups = {
      callback: [],
      batch: ids('send'),
      reply: ids('reply'),
      due: ids('reply', 'due'),
      booking: [],
      return: [],
      needs: ids('due', 'needs'),
      recovery: ids('reply', 'needs', 'recovery'),
      send: ids('needs', 'send'),
    };
    expect(todayQueue(groups)).toMatchObject({ count: 5, next: { id: 'reply', reason: 'reply' } });
    expect(todayQueue({ ...groups, reply: [] }).next?.reason).toBe('due');
    expect(todayQueue({ ...groups, reply: [], due: [] }).next?.reason).toBe('recovery');
    expect(todayQueue({ ...groups, reply: [], due: [], needs: [] }).next?.reason).toBe('recovery');
    expect(
      todayQueue({
        callback: [],
        batch: [],
        reply: [],
        due: [],
        booking: [],
        return: [],
        needs: [],
        recovery: [],
        send: [],
      }),
    ).toMatchObject({
      count: 0,
      next: undefined,
    });
  });

  it('tells the rep who opened the calendar and did not book', () => {
    const at = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const hour = 3_600_000;
    const open = { bookingOpenedAt: at(2 * hour) };
    const waiting = (lead: Parameters<typeof openedNotBooked>[0], booked = false) =>
      openedNotBooked(lead, booked, now.getTime());
    expect(waiting(open)).toBe(true);
    expect(waiting({})).toBe(false);
    expect(waiting(open, true)).toBe(false);
    expect(waiting({ bookingOpenedAt: at(hour / 6) })).toBe(false); // may still be booking
    expect(waiting({ bookingOpenedAt: at(15 * 24 * hour) })).toBe(false);
    expect(waiting({ ...open, followup_sent_at: at(hour) })).toBe(false);
    expect(waiting({ ...open, followup_sent_at: at(3 * hour) })).toBe(true);
    const second = { followup_sent_at: at(3 * hour), lastSentAt: at(hour) };
    expect(waiting({ ...open, ...second })).toBe(false); // the first send keeps its date
    for (const followup_outcome of ['dropped', 'replied', 'met_in_person'])
      expect(waiting({ ...open, followup_outcome })).toBe(false);

    const html = (over: Partial<BoardSession>) =>
      renderToStaticMarkup(
        <Today
          sessions={[session('open', { ...open, ...over })]}
          events={[]}
          timezone="UTC"
          reviewBeforeLive={false}
          now={now}
        />,
      );
    expect(html({ linkedin_url: 'https://www.linkedin.com/in/made-up' })).toMatch(
      /Opened booking, not booked[\s\S]*Write to/,
    );
    const noContact = html({
      linkedin_url: null,
      prospect_email: null,
      prospect_phone: null,
    });
    expect(noContact).toContain('Opened booking, not booked');
    expect(noContact).not.toContain('Write to');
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
    expect(html).not.toMatch(/Next up|No way to reach them|reminder=draft/);
    expect(today([{ ...dropped, openRequest: asked('email') }], [])).toMatch(
      /Next up.*Asked for an email/,
    );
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
    expect(html).toMatch(
      /Person opened older.*No way to reach them.*Person notes.*Add what you talked about/,
    );
    for (const name of ['opened older', 'opened newer', 'notes', 'cold']) {
      expect(html.split(`<bdi>Person ${name}</bdi>`)).toHaveLength(2);
    }
  });

  it('keeps the booked reply’s action available', () => {
    const html = today(
      [
        session('booked', {
          openRequest: asked('email'),
          bookings: [{ status: 'confirmed', starts_at: '2026-12-09T15:00:00Z' }] as never,
        }),
      ],
      [],
    );
    expect(html).toMatch(/Next up.*Asked for an email.*sessions\/booked\/edit\?tab=follow/);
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
    expect(html.split('More reminders')[0]?.match(/<bdi>Person urgent<\/bdi>/g)).toHaveLength(1);
    expect(html).toMatch(/Next up.*Person urgent.*reminder=draft/);
  });

  it.each([true, false])('keeps due reminders reachable when the hero was opened: %s', (opened) => {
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
    expect(html).toMatch(/aria-selected="true"[^>]*>To do</);
    expect(html).toContain('More reminders · 1');
    expect(html).toContain('reminder=draft');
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
    pathname.value = '/dashboard';
    const html = renderToStaticMarkup(<RepNav />);
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toMatch(/aria-current="page" href="\/dashboard"/);
    expect(html).toMatch(/Today.*aria-label="New lead".*People/);
  });

  it('hides the dock on Events and sessions', () => {
    pathname.value = '/events';
    expect(renderToStaticMarkup(<RepNav />)).toBe('');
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
    expect(html).toContain('Asked for a call');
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

describe('evening recovery on Today', () => {
  it('keeps opened recovery leads in queue order and keeps unopened leads in the list', () => {
    const old = '2026-11-26T18:00:00Z';
    const html = today(
      [
        session('newest'),
        session('old-complete', { registered_at: '2026-11-27T18:00:00Z' }),
        session('opened-name', {
          registered_at: old,
          prospect_company: null,
          prospect_name: 'Ari',
        }),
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
    expect(html).toMatch(/Next up.*Person newest/);
    const list = html.split('role="tabpanel"')[1] ?? '';
    expect(list).not.toContain('Person newest');
    expect(list).toMatch(/Person old-complete.*Ari.*No way to reach them/);
    expect(list.match(/href="\/sessions\//g)).toHaveLength(5);
    expect(list).toContain('tab=details&amp;recovery=linkedin');
    expect(list).toContain('tab=details#company');
    expect(html).not.toContain('Fictional private memo');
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
      'No way to reach them',
    );
  });
});

it('leaves a planned person out of waiting on you even when their notes or contact need work', () => {
  const html = renderToStaticMarkup(
    <Today
      sessions={[session('planned', { details_completed_at: null, problems: [] })]}
      events={[summit('2026-12-08')]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
      autopilotPlanned={['planned']}
    />,
  );
  expect(html).toContain('All clear');
});

it('shows readiness for a person without a card', () => {
  const html = renderToStaticMarkup(
    <People
      sessions={[session('ready', { cards: null, prospect_email: 'alex@example.test' })]}
      events={[summit('2026-12-08')]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
    />,
  );
  expect(html).toMatch(/data-alert[^>]*>Ready to send</);
});

it('puts a callback first and counts each person once across the queue and Autopilot', () => {
  const callback = session('ella', {
    prospect_name: 'Ella Moss',
    prospect_submitted_email: 'ella@mossworks.test',
    callbackRequestedAt: now.toISOString(),
  });
  const held = session('held', {
    followup_sent_at: now.toISOString(),
    prospect_email: 'held@example.test',
  });
  const html = renderToStaticMarkup(
    <Today
      sessions={[session('other'), callback, held]}
      events={[]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
      autopilotPlanned={['ella']}
      autopilotNeeds={[
        { sessionId: 'other', kind: 'first', reason: 'needs_approval' },
        { sessionId: 'held', kind: 'nudge', reason: 'reply_unknown' },
      ]}
      batch={[
        {
          sessionId: 'other',
          version: 1,
          key: 'other',
          kind: 'first',
          name: 'Other',
          email: 'other@example.test',
          subject: 'Follow-up',
          text: 'Message',
        },
      ]}
    />,
  );
  expect(html).toMatch(/3 <\/span>waiting on you/);
  expect(html).toMatch(/Next up.*Ella Moss.*Asked you to get back to them.*Ready to send/);
  expect(today([{ ...callback, followup_sent_at: now.toISOString() }], [])).not.toContain(
    'Asked you to get back to them',
  );
});

it('shows the actual Autopilot state in People', () => {
  const ready = (id: string, over: Partial<BoardSession> = {}) =>
    session(id, { prospect_email: `${id}@example.test`, cards: null, ...over });
  const html = renderToStaticMarkup(
    <People
      sessions={[
        ready('check'),
        ready('ready'),
        ready('missing', { prospect_email: null }),
        ready('planned'),
        ready('sent', { followup_sent_at: now.toISOString() }),
        ready('booked', { bookings: [{ status: 'confirmed' }] }),
      ]}
      events={[]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
      needs={[
        { sessionId: 'check', kind: 'first', reason: 'unconfirmed_address' },
        { sessionId: 'ready', kind: 'first', reason: 'needs_approval' },
        { sessionId: 'missing', kind: 'first', reason: 'no_email' },
      ]}
      planned={[{ sessionId: 'planned', dueAt: Date.parse('2026-12-09T09:00:00Z') }]}
    />,
  );
  for (const [id, label] of [
    ['check', 'Check email'],
    ['ready', 'Ready to send'],
    ['missing', 'Add contact'],
    ['planned', 'Going out Wed 9 Dec'],
    ['sent', 'Sent'],
    ['booked', 'Booked'],
  ]) {
    const row = html.split(`id="lead-${id}"`)[1]?.split('</li>')[0];
    expect(row).toContain(`>${label}<`);
  }
  expect(html).toContain('Without a card');
  expect(html).not.toContain('Card-free');
});

it.each([
  ['linkedin', 'Send on LinkedIn', { linkedin_url: 'https://www.linkedin.com/in/made-up-qr-lead' }],
  ['whatsapp', 'Send on WhatsApp', { prospect_phone: '+447700900123' }],
] as const)(
  'shows how to follow up with a nameless %s lead on Today, Next up and People',
  (manualChannel, label, contact) => {
    const lead = session('qr', { prospect_name: null, prospect_company: null, ...contact });
    const needs = [
      { sessionId: lead.id, kind: 'first', reason: 'no_email', manualChannel },
    ] as const;
    const props = { sessions: [lead], events: [], timezone: 'UTC', reviewBeforeLive: false, now };
    const next = renderToStaticMarkup(<Today {...props} autopilotNeeds={[...needs]} />);
    expect(next).toMatch(new RegExp(`Next up.*${label}.*>Open<`));
    expect(next).toContain('href="/sessions/qr/edit?tab=follow"');
    const todayList = renderToStaticMarkup(
      <Today
        {...props}
        sessions={[lead, session('reply', { openRequest: asked('call') })]}
        autopilotNeeds={[...needs]}
      />,
    );
    expect(todayList).toContain(label);
    const people = renderToStaticMarkup(<People {...props} needs={[...needs]} />);
    expect(people).toContain(label);
    expect(next + todayList + people).not.toMatch(/>Add name<|>Add contact<|>No email</);
  },
);

it('ranks a return below booking, with a single reason per lead', () => {
  const signalAt = new Date(now.getTime() - 3_600_000).toISOString();
  const html = renderToStaticMarkup(
    <Today
      rightMoment
      batch={[
        {
          sessionId: 'both',
          version: 1,
          key: 'batch-test',
          kind: 'first',
          name: 'Person both',
          email: 'person@example.test',
          subject: 'Follow-up draft',
          text: 'Fictional draft.',
        },
      ]}
      sessions={[
        session('return', { pageReturnedAt: signalAt }),
        session('both', { bookingOpenedAt: signalAt, pageReturnedAt: signalAt }),
      ]}
      events={[]}
      timezone="UTC"
      reviewBeforeLive={false}
      now={now}
    />,
  );
  expect(html).toMatch(/Opened booking, not booked[\s\S]*Came back to your page/);
  expect(html.match(/Came back to your page/g)).toHaveLength(1);
  expect(html).not.toContain('Ready to send');
});

it('clears a return on the same follow-up outcomes as a booking signal', () => {
  const at = (age: number) => new Date(now.getTime() - age).toISOString();
  const lead = { pageReturnedAt: at(day) };
  const waiting = (override = {}, booked = false) =>
    cameBackToPage({ ...lead, ...override }, booked, now.getTime());

  expect(waiting()).toBe(true);
  expect(waiting({ pageReturnedAt: at(14 * day) })).toBe(true);
  expect(waiting({ pageReturnedAt: at(14 * day + 1) })).toBe(false);
  expect(waiting({ followup_sent_at: at(2 * day) })).toBe(true);
  expect(waiting({ followup_sent_at: at(day) })).toBe(false);
  expect(waiting({ lastSentAt: at(0) })).toBe(false);
  expect(waiting({}, true)).toBe(false);
  for (const followup_outcome of ['dropped', 'replied', 'met_in_person']) {
    expect(waiting({ followup_outcome })).toBe(false);
  }
});
