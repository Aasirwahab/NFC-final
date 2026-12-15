import { describe, expect, it } from 'vitest';
import {
  askActionLabel,
  activeBoardEvent,
  boardBookingStart,
  boardDate,
  boardDateContext,
  peopleHref,
  boardLeadState,
  boardTimestamp,
  leadGroup,
  nearestBoardEvent,
  leadStatus,
  needsAttention,
  relativeTime,
  whatsappHref,
} from '@/lib/rep/board';
import { filterLeads } from '@/lib/rep/people';

const countSession = {
  first_viewed_at: null,
  problems: ['Deliveries'],
  custom_problems: null,
  enrichment_status: 'completed',
  details_revision: 2,
  pitch_approved_revision: null,
  has_rep_pitch: false,
  bookings: [],
} satisfies Parameters<typeof boardLeadState>[0];

const lead = {
  viewed: false,
  booked: false,
  complete: true,
  enrichment: 'completed',
  held: false,
  edited: false,
  approved: false,
};

describe('Signal board', () => {
  it('uses UTC for an invalid time zone and keeps the local day for a valid zone', () => {
    const now = new Date('2026-12-08T00:30:00Z');
    expect(boardDate(now, 'Invalid/Zone')).toBe('2026-12-08');
    expect(boardDate(now, 'America/Los_Angeles')).toBe('2026-12-07');
  });

  it('links to a selected event or the full board', () => {
    expect(peopleHref('event-id')).toBe('/people?event=event-id');
    expect(peopleHref()).toBe('/people');
  });

  it('derives lead state from the current revision, the rep edit and booking statuses', () => {
    expect(
      boardLeadState(
        {
          ...countSession,
          first_viewed_at: '2026-12-08T12:01:00Z',
          pitch_approved_revision: 1,
          bookings: [{ status: 'rescheduled' }],
        },
        true,
      ),
    ).toEqual({ ...lead, viewed: true, booked: true, held: true, metInPerson: false, sent: false });
    expect(
      boardLeadState({ ...countSession, bookings: [{ status: 'cancelled' }] }, true),
    ).toMatchObject({ booked: false, held: true });
    expect(boardLeadState({ ...countSession, has_rep_pitch: true }, true)).toMatchObject({
      edited: true,
      held: false,
    });
    expect(boardLeadState({ ...countSession, pitch_approved_revision: 2 }, true)).toMatchObject({
      approved: true,
      held: false,
    });
  });

  it('counts a typed conversation with no selected chips as complete', () => {
    expect(
      boardLeadState({ ...countSession, problems: [], custom_problems: 'Delays' }, false),
    ).toMatchObject({ complete: true });
    expect(
      boardLeadState({ ...countSession, problems: [], custom_problems: '   ' }, false),
    ).toMatchObject({ complete: false });
  });

  it('searches names, companies and displayed card codes without case or outer whitespace', () => {
    const named = { searchText: 'Maya Lane Northstar' };
    const unnamed = { searchText: 'Card K7M3-PQ2X' };
    const leads = [named, unnamed];
    expect(filterLeads(leads, '  MAYA ')).toEqual([named]);
    expect(filterLeads(leads, 'northstar')).toEqual([named]);
    expect(filterLeads(leads, 'k7m3-pq2x')).toEqual([unnamed]);
    expect(filterLeads(leads, 'missing')).toEqual([]);
    expect(filterLeads(leads, '')).toEqual(leads);
  });
  it('uses the same active event window as card registration', () => {
    const today = { name: 'Today', event_date: '2026-12-08' };
    const tomorrow = { name: 'Tomorrow', event_date: '2026-12-09' };
    const yesterday = { name: 'Yesterday', event_date: '2026-12-07' };
    expect(activeBoardEvent([tomorrow, today, yesterday], '2026-12-08')).toBe(today);
    expect(activeBoardEvent([yesterday, tomorrow], '2026-12-08')).toBe(tomorrow);
    expect(activeBoardEvent([yesterday, tomorrow], '2026-12-12')).toBeUndefined();
  });
  it('ignores Unsorted and events without a date', () => {
    const unsorted = { name: 'Unsorted', event_date: '2026-12-08' };
    const undated = { name: 'Conference', event_date: null };
    expect(activeBoardEvent([unsorted, undated], '2026-12-08')).toBeUndefined();
  });

  it.each([
    ['2026-12-08T12:01:00Z', 'just now'],
    ['2026-12-08T12:00:00Z', 'just now'],
    ['2026-12-08T11:59:00Z', '1m ago'],
    ['2026-12-08T11:00:00Z', '1h ago'],
    ['2026-12-07T12:00:00Z', '1d ago'],
    ['invalid-date', 'Unknown time'],
  ])('formats relative time for %s', (iso, expected) => {
    expect(relativeTime(iso, new Date('2026-12-08T12:00:00Z'))).toBe(expected);
  });

  it('groups by next action, with unfinished drafts separate until live', () => {
    expect(leadGroup(lead, false)).toBe('waiting');
    expect(leadGroup({ ...lead, viewed: true }, false)).toBe('hot');
    expect(leadGroup({ ...lead, viewed: true }, true)).toBe('reply-now');
    expect(leadGroup({ ...lead, complete: false }, true)).toBe('reply-now');
    expect(leadGroup({ ...lead, enrichment: 'processing', held: true }, false)).toBeNull();
  });

  it('keeps booked leads waiting and preserves card-free triage', () => {
    expect(leadGroup({ ...lead, booked: true, viewed: true }, false)).toBe('waiting');
    expect(leadGroup({ ...lead, booked: true }, true)).toBe('waiting');
    // A sent follow-up waits on them, viewed or not; an open ask or Needs you still comes first.
    expect(leadGroup({ ...lead, viewed: true, sent: true }, false)).toBe('waiting');
    expect(leadGroup({ ...lead, viewed: true, sent: true }, true)).toBe('reply-now');
    expect(leadGroup({ ...lead, complete: false, sent: true }, false)).toBe('needs-you');
    expect(
      boardLeadState({ ...countSession, followup_sent_at: '2026-12-08T12:00:00Z' }, false).sent,
    ).toBe(true);
    expect(leadGroup(lead, true, { cardFree: true })).toBe('saved');
    expect(leadGroup({ ...lead, complete: false }, false, { cardFree: true })).toBe('needs-you');
  });

  it('keeps unfinished booked leads in Needs you even with an open request', () => {
    expect(leadGroup({ ...lead, booked: true, complete: false }, true)).toBe('needs-you');
  });

  it('formats ask times relative to the rep’s calendar date and tolerates invalid timestamps', () => {
    const format = boardTimestamp(boardDateContext(new Date('2026-12-10T08:00:00Z'), 'Asia/Dubai'));
    expect(format(Date.parse('2026-12-10T13:30:00Z'))).toBe('Today 17:30');
    expect(format(Date.parse('2026-12-09T13:30:00Z'))).toBe('Yesterday 17:30');
    expect(format(Date.parse('2026-12-07T13:30:00Z'))).toBe('Mon 7 Dec · 17:30');
    expect(format(Date.parse('2026-12-09T21:00:00Z'))).toBe('Today 01:00');
    expect(format(Date.parse('invalid-date'))).toBe('Unknown time');
  });

  it('uses the soonest valid upcoming booking, or the most recent past booking', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const booking = (starts_at: string, status = 'confirmed') => ({ starts_at, status });
    const past = [booking('2026-12-07T12:00:00Z'), booking('2026-12-09T12:00:00Z')];
    const future = [
      booking('2026-12-11T14:00:00Z'),
      booking('2026-12-10T12:30:00Z', 'cancelled'),
      booking('2026-12-10T13:00:00Z', 'rescheduled'),
      booking('invalid-date'),
    ];
    expect(boardBookingStart([...past, ...future], now)).toBe(Date.parse('2026-12-10T13:00:00Z'));
    expect(boardBookingStart(past, now)).toBe(Date.parse('2026-12-09T12:00:00Z'));
    expect(boardBookingStart([{ status: 'confirmed', starts_at: null }], now)).toBe(Infinity);
  });

  it('uses the nearest dated event when none is within the registration window', () => {
    const recent = { name: 'Recent', event_date: '2026-12-02' };
    const earlier = { name: 'Earlier', event_date: '2026-11-28' };
    const future = { name: 'Future', event_date: '2026-12-18' };
    expect(nearestBoardEvent([earlier, future, recent], '2026-12-08')).toBe(recent);
  });

  it('separates missing details, held notes and live fallback notes', () => {
    expect(leadStatus({ ...lead, complete: false, viewed: true })).toBe('Needs conversation');
    expect(leadStatus({ ...lead, booked: true, viewed: true })).toBe('Booked');
    expect(leadStatus({ ...lead, held: true, viewed: true })).toBe('Review note');
    expect(leadStatus({ ...lead, enrichment: 'failed', viewed: true })).toBe('Check draft');
    expect(leadStatus({ ...lead, enrichment: 'processing' })).toBe('Writing note');
    expect(leadStatus({ ...lead, viewed: true })).toBe('Viewed');
    expect(needsAttention({ ...lead, enrichment: 'failed', edited: true })).toBe(false);
    expect(needsAttention({ ...lead, enrichment: 'queued', held: true })).toBe(false);
    expect(needsAttention({ ...lead, enrichment: 'failed' })).toBe(true);
    expect(needsAttention({ ...lead, complete: false })).toBe(true);
  });

  it('clears an explicitly kept safe note from To check', () => {
    const kept = { ...lead, enrichment: 'failed', approved: true };
    expect(needsAttention(kept)).toBe(false);
    expect(leadStatus(kept)).toBe('Check draft');
    expect(needsAttention({ ...kept, complete: false })).toBe(true);
  });

  it.each([
    ['https://example.com/?text=hello', null],
    ['+1 415 555 0132?text=hello', null],
    ['ext 12', null],
    ['123456', null],
    ['+44 (7700) 900-456', 'https://wa.me/447700900456'],
    ['+1 415 555 0132', 'https://wa.me/14155550132'],
    ['   ', null],
    [null, null],
  ])('uses only digits in WhatsApp links for %s', (phone, href) => {
    expect(whatsappHref(phone)).toBe(href);
  });
});

it('treats a lead met in person as done for follow-up, but a new ask still reaches Reply now', () => {
  const lead = {
    viewed: false,
    booked: false,
    complete: true,
    enrichment: 'completed',
    held: false,
    edited: false,
    approved: true,
    metInPerson: true,
  };
  expect(leadGroup(lead, false)).toBe('saved');
  expect(leadGroup({ ...lead, viewed: true }, false)).toBe('saved');
  expect(leadGroup(lead, true)).toBe('reply-now');
  expect(leadStatus(lead)).toBe('Met in person');
});

describe('the Reply now action', () => {
  it('names what the rep does for the prospect', () => {
    expect(askActionLabel('linkedin', 'Priya')).toBe('Message Priya');
    expect(askActionLabel('whatsapp', 'Priya')).toBe('WhatsApp Priya');
    expect(askActionLabel('email', 'Priya')).toBe('Email Priya');
    expect(askActionLabel('call', 'Priya')).toBe('Call Priya');
    expect(askActionLabel('text', 'Priya')).toBe('Text Priya');
  });
});
