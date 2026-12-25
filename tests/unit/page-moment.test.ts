import { describe, expect, it } from 'vitest';
import { pageMoment, pickZone, type MomentInput } from '@/lib/landing/moment';

const base: MomentInput = {
  now: new Date('2026-12-22T21:30:00Z'),
  zone: 'Europe/London',
  metZone: 'Europe/London',
  registeredAt: '2026-12-22T19:00:00Z',
  eventDate: '2026-12-22',
  firstViewedAt: null,
  hasBooking: true,
  bookingOpened: false,
  booked: false,
  asked: false,
  closed: false,
};
const at = (now: string, over: Partial<MomentInput> = {}) =>
  pageMoment({ ...base, now: new Date(now), ...over });

describe('the prospect page by time', () => {
  it.each([
    ['2026-12-22T21:30:00Z', 'Good evening', 'tonight'],
    ['2026-12-23T01:00:00Z', 'Good evening', 'tonight'], // the night runs past midnight
    ['2026-12-23T08:00:00Z', 'Good morning', 'last night'],
    ['2026-12-23T13:00:00Z', 'Good afternoon', 'last night'],
    ['2026-12-24T09:00:00Z', 'Good morning', null],
  ])('at %s says %s, met %s', (now, greeting, met) => {
    expect(at(now)).toMatchObject({ greeting, met });
  });

  it('calls a daytime meeting today, then yesterday', () => {
    const day = { registeredAt: '2026-12-22T11:00:00Z' };
    expect(at('2026-12-22T19:00:00Z', day).met).toBe('today');
    expect(at('2026-12-23T09:00:00Z', day).met).toBe('yesterday');
  });

  it('never dates the meeting from a lead typed in on another day, or with no event date', () => {
    expect(at('2026-12-23T10:00:00Z', { registeredAt: '2026-12-23T09:00:00Z' }).met).toBeNull();
    expect(at('2026-12-23T10:00:00Z', { eventDate: null }).met).toBeNull();
    expect(at('2026-12-23T10:00:00Z', { registeredAt: null }).met).toBeNull();
  });

  it('uses the visitor clock, and says nothing about time without one', () => {
    expect(at('2026-12-22T21:30:00Z', { zone: 'Asia/Tokyo' }).greeting).toBe('Good morning');
    // 10am in London is evening in Tokyo: no guess about "tonight".
    expect(
      at('2026-12-22T18:00:00Z', { zone: 'Asia/Tokyo', registeredAt: '2026-12-22T10:00:00Z' }).met,
    ).toBeNull();
    expect(at('2026-12-22T21:30:00Z', { zone: null })).toMatchObject({ greeting: null, met: null });
    expect(pickZone('Asia/Tokyo', 'Europe/London')).toBe('Asia/Tokyo');
    expect(pickZone('not/a-zone', 'Europe/London')).toBe('Europe/London');
    expect(pickZone(null, 'UTC')).toBeNull();
    expect(pickZone('UTC', null)).toBe('UTC');
  });
});

describe('the prospect page by what happened before', () => {
  const later = '2026-12-25T10:00:00Z';
  const seen = { firstViewedAt: '2026-12-22T20:00:00Z' };

  it('offers a time to someone who opened the calendar and did not book', () => {
    expect(at(later, { ...seen, bookingOpened: true }).nudge).toBe('book');
    expect(at(later, { ...seen, bookingOpened: true, hasBooking: false }).nudge).toBe('back');
  });

  it('welcomes back after two days, not sooner', () => {
    expect(at(later, seen).nudge).toBe('back');
    expect(at('2026-12-23T10:00:00Z', seen).nudge).toBeNull();
    expect(at(later).nudge).toBeNull();
  });

  it.each(['booked', 'asked', 'closed'] as const)('says nothing extra when %s', (state) => {
    expect(at(later, { ...seen, bookingOpened: true, [state]: true }).nudge).toBeNull();
  });
});
