import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const results = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  getEvent: vi.fn(),
  listSessions: vi.fn(),
  getProfile: vi.fn(),
  listPlaybookProblems: vi.fn(async () => []),
  listEventDetailSessions: vi.fn(),
}));
vi.mock('@/lib/db/rep', () => db);
vi.mock('@/lib/db/results', () => ({ resultsForEvent: results }));
const team = vi.hoisted(() => vi.fn(async (): Promise<object | null> => null));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/db/team', () => ({ teamEventState: team }));
vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

import EventDetailPage from '@/app/(app)/events/[id]/results/page';
import { DotNumber, HourlyDots } from '@/app/(app)/events/event-detail';
import {
  chartFoot,
  dayHourSlots,
  eventFunnel,
  funnelNotes,
  slotText,
  todaySlots,
  type FunnelSession,
} from '@/lib/rep/event-detail';
import { eventResults } from '@/lib/domain/event-results';
import { cardServesPage, pageAvailability } from '@/lib/domain/render-state';
import { filledSteps, leadProgress } from '@/lib/rep/lead-progress';

const verified = {
  status: 'active',
  written_at: '2026-12-10T08:00:00Z',
  verified_at: '2026-12-10T08:30:00Z',
  screen_issued_at: null,
  prospect_details_removed: false,
};

function lead(overrides: Partial<FunnelSession> = {}): FunnelSession {
  return {
    card_id: 'card',
    cards: verified,
    details_completed_at: '2026-12-10T09:00:00Z',
    problems: ['pricing'],
    custom_problems: null,
    has_rep_pitch: false,
    enrichment_status: 'completed',
    details_revision: 1,
    pitch_approved_revision: 1,
    first_viewed_at: null,
    bookings: [],
    ...overrides,
  };
}

const unverifiedSticker = { ...verified, status: 'available', verified_at: null };

/** What each lead's own bar says, summed: the funnel must equal this. */
function fromBars(sessions: FunnelSession[], review: boolean) {
  const sums = [0, 0, 0, 0];
  for (const s of sessions) {
    const steps = leadProgress({
      registered_at: '2026-12-10T09:00:00Z',
      card_id: s.card_id,
      card_ok: s.cards ? cardServesPage(s.cards) : false,
      availability: pageAvailability({ ...s, rep_pitch: s.has_rep_pitch ? 'x' : null }, review),
      enrichment_status: s.enrichment_status,
      enrichment_completed_at: null,
      rep_pitch: s.has_rep_pitch ? 'x' : null,
      rep_pitch_edited_at: null,
      pitch_approved_at: null,
      pitch_approved_revision: s.pitch_approved_revision,
      details_revision: s.details_revision,
      first_viewed_at: s.first_viewed_at,
      booking: s.bookings.some(({ status }) => status === 'confirmed' || status === 'rescheduled')
        ? { created_at: null }
        : null,
    });
    steps.forEach((step, index) => {
      if (step.reached) sums[index]!++;
    });
    expect(filledSteps(steps)).toBeGreaterThan(0);
  }
  return sums;
}

describe('event funnel', () => {
  const sessions: FunnelSession[] = [
    lead(),
    lead({ first_viewed_at: '2026-12-10T10:00:00Z' }),
    lead({
      first_viewed_at: '2026-12-10T10:00:00Z',
      bookings: [{ status: 'confirmed' }],
    }),
    lead({ bookings: [{ status: 'cancelled' }] }),
    lead({ cards: unverifiedSticker }),
    lead({ cards: { ...verified, prospect_details_removed: true } }),
    lead({ details_completed_at: null }),
    lead({ enrichment_status: 'processing' }),
    lead({ enrichment_status: 'processing', has_rep_pitch: true }),
    lead({ card_id: null, cards: null }),
  ];

  it.each([false, true])('agrees with every lead bar (review before live: %s)', (review) => {
    const funnel = eventFunnel(sessions, review);
    expect([funnel.met, funnel.live, funnel.viewed, funnel.booked]).toEqual(
      fromBars(sessions, review),
    );
  });

  it('counts people by the bar rules, with zero shown as 0', () => {
    expect(eventFunnel([], false)).toMatchObject({ met: 0, live: 0, viewed: 0, booked: 0 });
    const funnel = eventFunnel(sessions, false);
    // live: 1, 2, 3, 4, own words (9); not: unverified sticker, removed, no details, processing
    expect(funnel).toMatchObject({ met: 10, live: 5, viewed: 2, booked: 1, cardFree: 1 });
  });

  it('holds a page for review until the rep approves it, unless they wrote their own note', () => {
    const waiting = [
      lead({ pitch_approved_revision: null }),
      lead({ pitch_approved_revision: null, has_rep_pitch: true }),
    ];
    expect(eventFunnel(waiting, false)).toMatchObject({ live: 2, held: 0 });
    expect(eventFunnel(waiting, true)).toMatchObject({ live: 1, held: 1 });
  });

  it('does not count an unverified sticker as page live or held', () => {
    expect(
      eventFunnel([lead({ cards: unverifiedSticker, pitch_approved_revision: null })], true),
    ).toMatchObject({ met: 1, live: 0, held: 0 });
  });

  it('writes footnotes only for what is true', () => {
    expect(funnelNotes({ met: 4, live: 4, cardFree: 0, held: 0 })).toEqual([]);
    expect(funnelNotes({ met: 8, live: 7, cardFree: 1, held: 0 })).toEqual([
      '1 card-free lead has no page yet.',
    ]);
    expect(funnelNotes({ met: 8, live: 3, cardFree: 3, held: 2 })).toEqual([
      '3 card-free leads have no page yet.',
      '2 pages are held for your review.',
    ]);
    expect(funnelNotes({ met: 5, live: 3, cardFree: 0, held: 0 })).toEqual([]);
    expect(funnelNotes({ met: 6, live: 3, cardFree: 1, held: 0 })).toEqual([
      '1 card-free lead has no page yet.',
    ]);
  });
});

describe('by hour', () => {
  // Dubai is UTC+4: 04:30Z is 08:30, 05:10Z is 09:10, 21:00Z is 01:00 the next day.
  const times = ['2026-12-10T04:30:00Z', '2026-12-10T05:10:00Z', '2026-12-10T21:00:00Z'];
  const noon = new Date('2026-12-10T12:00:00Z'); // 16:00 in Dubai

  it("buckets today by the rep's local hour and ends at now", () => {
    const slots = todaySlots(times, 'Asia/Dubai', '2026-12-10', noon);
    expect(slots.map(({ hour, count }) => [hour, count])).toEqual([
      [8, 1],
      [9, 1],
      [10, 0],
      [11, 0],
      [12, 0],
      [13, 0],
      [14, 0],
      [15, 0],
      [16, 0],
    ]);
    expect(slots.at(-1)?.current).toBe(true);
    expect(chartFoot(slots, true)).toBe('By hour');
  });

  it('is at least six wide even with no one met yet', () => {
    const slots = todaySlots([], 'UTC', '2026-12-10', noon);
    expect(slots.map(({ hour }) => hour)).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it('falls back to UTC for an invalid timezone', () => {
    const slots = todaySlots(times, 'Not/AZone', '2026-12-10', noon);
    expect(slots.at(-1)?.hour).toBe(12);
    expect(slots.find(({ hour }) => hour === 4)?.count).toBe(1);
  });

  it('tells a repeated hour apart when the clocks go back', () => {
    // London, 2026-10-25: 01:00-02:00 happens twice (BST then GMT).
    const met = ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z', '2026-10-25T01:40:00Z'];
    const slots = todaySlots(met, 'Europe/London', '2026-10-25', new Date('2026-10-25T02:10:00Z'));
    const ones = slots.filter(({ hour }) => hour === 1);
    expect(ones.map(({ count }) => count)).toEqual([1, 2]);
    expect(new Set(ones.map(({ zone }) => zone)).size).toBe(2);
    expect(slotText(ones[1]!)).toContain('GMT');
  });

  it('keeps every count through a half-hour clock change', () => {
    // Lord Howe, 2026-10-04: 02:00 at +10:30 jumps to 02:30 at +11.
    const met = ['2026-10-03T14:40:00Z', '2026-10-03T15:40:00Z', '2026-10-03T16:10:00Z'];
    const slots = todaySlots(
      met,
      'Australia/Lord_Howe',
      '2026-10-04',
      new Date('2026-10-03T17:05:00Z'),
    );
    expect(slots.reduce((sum, { count }) => sum + count, 0)).toBe(3);
    expect(slots.slice(-4).map(({ hour, count }) => [hour, count])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 0],
    ]);
  });

  it('keeps both zones and the true end hour when a repeated hour is binned', () => {
    // London, 2026-10-25: 01:00 BST then 01:00 GMT share the first two-hour column.
    const met = ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'];
    const slots = todaySlots(met, 'Europe/London', '2026-10-25', new Date('2026-10-25T13:10:00Z'));
    expect(slots[0]).toMatchObject({ hour: 1, endHour: 1, span: 2, count: 2 });
    expect(slotText(slots[0]!)).toBe('01:00 GMT+1 to 01:00 GMT+0, 2 met');
  });

  it('keeps both half-hours when Lord Howe clocks go back', () => {
    // 2026-04-05: 02:00 at +11 goes back to 01:30 at +10:30.
    const met = ['2026-04-04T14:20:00Z', '2026-04-04T15:10:00Z', '2026-04-04T15:40:00Z'];
    const slots = todaySlots(
      met,
      'Australia/Lord_Howe',
      '2026-04-05',
      new Date('2026-04-04T15:45:00Z'),
    );
    const ones = slots.filter(({ hour }) => hour === 1);
    expect(ones.map(({ count, zone }) => [count, zone])).toEqual([
      [1, 'GMT+11'],
      [1, 'GMT+10:30'],
    ]);
    expect(slots.at(-1)).toMatchObject({ hour: 2, count: 1, current: true });
  });

  it('skips the hour that never happens when the clocks go forward', () => {
    // London, 2026-03-29: 01:00 GMT jumps to 02:00 BST.
    const met = ['2026-03-29T00:30:00Z', '2026-03-29T01:30:00Z'];
    const slots = todaySlots(met, 'Europe/London', '2026-03-29', new Date('2026-03-29T02:10:00Z'));
    expect(slots.slice(-3).map(({ hour, count }) => [hour, count])).toEqual([
      [0, 1],
      [2, 1],
      [3, 0],
    ]);
  });

  it('says the real hour for Now when the last two-hour column holds one hour', () => {
    const slots = todaySlots(
      ['2026-12-10T00:10:00Z', '2026-12-10T12:15:00Z'],
      'UTC',
      '2026-12-10',
      new Date('2026-12-10T12:30:00Z'),
    );
    expect(slots.at(-1)).toMatchObject({ hour: 12, endHour: 12, span: 1, current: true });
    expect(slotText(slots.at(-1)!)).toBe('12:00, 1 met');
    expect(renderToStaticMarkup(<HourlyDots slots={slots} />)).toContain('Now 12:00.');
    expect(chartFoot(slots, true)).toBe('By 2 hours');
  });

  it('folds every date into the local hour of the day for a past event', () => {
    const slots = dayHourSlots([...times, '2026-11-01T05:40:00Z'], 'Asia/Dubai');
    expect(slots.find(({ hour }) => hour === 9)?.count).toBe(2);
    expect(slots.some(({ current }) => current)).toBe(false);
    expect(chartFoot(slots, false)).toBe('Local hour of day · all dates');
    expect(dayHourSlots([], 'UTC')).toEqual([]);
  });

  it('bins into two-hour columns past twelve', () => {
    const met = Array.from(
      { length: 24 },
      (_, hour) => `2026-12-10T${String(hour).padStart(2, '0')}:10:00Z`,
    );
    const slots = dayHourSlots(met, 'UTC');
    expect(slots).toHaveLength(12);
    expect(slots.every(({ span, count }) => span === 2 && count === 2)).toBe(true);
    expect(chartFoot(slots, false)).toBe('Local 2-hour blocks · all dates');
    const today = todaySlots(met, 'UTC', '2026-12-10', new Date('2026-12-10T23:30:00Z'));
    expect(today).toHaveLength(12);
    expect(today.at(-1)).toMatchObject({ current: true, hour: 22, span: 2 });
    expect(chartFoot(today, true)).toBe('By 2 hours');
  });
});

describe('dot number', () => {
  it('pads to two digits and keeps the number as text', () => {
    const html = renderToStaticMarkup(<DotNumber value={8} />);
    expect(html).toContain('aria-label="8"');
    expect(html).toContain('viewBox="0 0 7 5"');
    expect(renderToStaticMarkup(<DotNumber value={120} />)).toContain('viewBox="0 0 11 5"');
  });
});

describe('event detail page', () => {
  const id = 'd0593ee1-abce-40b2-98df-5a789d1dc5d8';
  const now = new Date('2026-12-10T12:00:00Z');

  function render(eventDate: string | null, sessions: unknown[], tab?: string) {
    const event = { id, name: 'Fleet Summit', event_date: eventDate, niches: [] };
    results.mockResolvedValue({
      event,
      results: eventResults({ sessions: [], events: [], bookings: [], ratings: [] }),
    });
    db.getEvent.mockResolvedValue(event);
    db.listSessions.mockResolvedValue(sessions);
    db.getProfile.mockResolvedValue({ timezone: 'Asia/Dubai', review_before_live: false });
    db.listEventDetailSessions.mockResolvedValue(sessions);
    return EventDetailPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({ tab }),
    });
  }
  const row = (registered_at: string, overrides: Partial<FunnelSession> = {}) => ({
    ...lead(overrides),
    id: crypto.randomUUID(),
    event_id: id,
    registered_at,
    followup_outcome: null,
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    return () => vi.useRealTimers();
  });

  it('adds the team parts only for a team member, and the report only for a manager', async () => {
    const page = async (state: object | null) => {
      team.mockResolvedValueOnce(state);
      return renderToStaticMarkup(await render('2026-12-10', []));
    };
    const state = { team: 'Example Fleet', role: 'rep', teamEventId: null, private: 2 };
    expect(await page(null)).not.toMatch(/Only you see|Shared with|>Team</);
    expect(await page(state)).toContain('Only you see this event');
    const shared = await page({ ...state, teamEventId: 'shared-1' });
    expect(shared).toContain('2 people are still private');
    expect(shared).not.toContain('/events/team/');
    expect(await page({ ...state, role: 'manager', teamEventId: 'shared-1' })).toContain(
      '/events/team/shared-1',
    );
    team.mockRejectedValueOnce(new Error('down'));
    expect(renderToStaticMarkup(await render('2026-12-10', []))).toContain('People met');
  });

  it('shows the date and keeps the chart scoped to the local event day', async () => {
    const live = renderToStaticMarkup(await render('2026-12-10', []));
    expect(live).toContain('Today · People met');
    expect(live).toContain('10 Dec 2026');

    const past = renderToStaticMarkup(await render('2026-11-01', []));
    expect(past).not.toContain('Event live');
    expect(past).toContain('1 Nov 2026');
    expect(past).toContain('People met');
    expect(past).not.toContain('Today · People met');
  });

  it('counts today in the rep timezone and labels the hours', async () => {
    const html = renderToStaticMarkup(
      await render('2026-12-10', [
        row('2026-12-10T05:30:00Z'),
        row('2026-12-10T06:10:00Z', { first_viewed_at: '2026-12-10T07:00:00Z' }),
        row('2026-12-08T06:10:00Z'),
      ]),
    );
    // Dubai: 09:30 and 10:10 today, now 16:00; the third lead is from another day.
    expect(html).toContain('aria-label="2"');
    expect(html).toMatch(/<p class="[^"]*tileFoot[^"]*">By hour<\/p>/);
    expect(html).toContain('09:00, 1 met; 10:00, 1 met');
    expect(html).toContain('Now');
    expect(html).toContain('>3</span><span class="_label_');
  });

  it('hides to-fix at zero and links it to the needs-you filter otherwise', async () => {
    const calm = renderToStaticMarkup(await render('2026-12-10', [row('2026-12-10T05:30:00Z')]));
    expect(calm).not.toContain('to fix');
    const busy = renderToStaticMarkup(
      await render('2026-12-10', [row('2026-12-10T05:30:00Z', { problems: [] })]),
    );
    expect(busy).toContain('1 to fix');
    expect(busy).toContain(`href="/people?event=${id}&amp;filter=needs-you"`);
  });

  it('links to the leads and the CSV export of this event', async () => {
    const html = renderToStaticMarkup(await render('2026-12-10', []));
    expect(html).toContain(`href="/people?event=${id}"`);
    expect(html).toContain(`href="/api/events/${id}/export"`);
    expect(html).not.toContain('<dt>Met</dt>');
  });

  it('keeps the hourly chart and funnel folded', async () => {
    const html = renderToStaticMarkup(
      await render('2026-12-10', [
        row('2026-12-10T05:30:00Z'),
        row('2026-12-10T05:40:00Z', { details_completed_at: null }),
      ]),
    );
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Hourly chart and funnel/);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).not.toContain('no live page yet');
  });
  it('keeps Prepare read-only and shows capture and event people on Live', async () => {
    const prepare = renderToStaticMarkup(await render('2026-12-10', [], 'prepare'));
    expect(prepare).toContain('Cards you aim to hand out');
    expect(prepare).not.toContain('<input');
    expect(prepare).not.toContain('Hourly chart and funnel');
    const live = renderToStaticMarkup(
      await render(
        '2026-12-10',
        [
          {
            ...row('2026-12-10T05:30:00Z'),
            prospect_name: 'Ari Test',
            followup_sent_at: now.toISOString(),
          },
        ],
        'live',
      ),
    );
    expect(live).toContain('Capture someone');
    expect(live).toContain('Ari Test');
    expect(live).toContain('>Sent<');
    expect(live).not.toContain('Hourly chart and funnel');
    expect(db.listSessions).toHaveBeenCalledWith('rep', { eventId: id, board: true });
  });
});
