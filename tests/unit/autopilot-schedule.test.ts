import { describe, expect, it } from 'vitest';
import { nextSlot, PREVIEW_MS, zonedInstant } from '@/lib/autopilot/schedule';

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const NINE = 540;

describe('nextSlot', () => {
  it('is the next 9:00 in the rep’s own zone', () => {
    expect(iso(nextSlot(at('2027-01-11T20:00:00Z'), NINE, 'Europe/London'))).toBe(
      '2027-01-12T09:00:00Z',
    );
    expect(iso(nextSlot(at('2027-01-11T20:00:00Z'), NINE, 'America/New_York'))).toBe(
      '2027-01-12T14:00:00Z',
    );
    expect(iso(nextSlot(at('2027-01-11T20:00:00Z'), NINE, 'Asia/Colombo'))).toBe(
      '2027-01-12T03:30:00Z',
    );
  });

  it('always leaves two hours to look', () => {
    expect(iso(nextSlot(at('2027-01-12T07:00:00Z'), NINE, 'Europe/London'))).toBe(
      '2027-01-12T09:00:00Z',
    );
    expect(iso(nextSlot(at('2027-01-12T07:00:01Z'), NINE, 'Europe/London'))).toBe(
      '2027-01-13T09:00:00Z',
    );
    expect(iso(nextSlot(at('2027-01-12T08:59:00Z'), NINE, 'Europe/London', 0))).toBe(
      '2027-01-12T09:00:00Z',
    );
  });

  it('stays 9:00 across both daylight-saving changes', () => {
    // UK clocks go forward on 28 March 2027 and back on 31 October 2027.
    expect(iso(nextSlot(at('2027-03-27T20:00:00Z'), NINE, 'Europe/London'))).toBe(
      '2027-03-29T08:00:00Z',
    );
    expect(iso(nextSlot(at('2027-03-26T20:00:00Z'), NINE, 'Europe/London'))).toBe(
      '2027-03-29T08:00:00Z',
    );
    expect(iso(nextSlot(at('2027-10-30T20:00:00Z'), NINE, 'Europe/London'))).toBe(
      '2027-11-01T09:00:00Z',
    );
    // US: forward on 14 March 2027.
    expect(iso(nextSlot(at('2027-03-14T02:00:00Z'), NINE, 'America/New_York'))).toBe(
      '2027-03-15T13:00:00Z',
    );
  });

  it('handles a time the clocks skip, and one that comes twice', () => {
    const skipped = zonedInstant({ year: 2027, month: 3, day: 28 }, 90, 'Europe/London');
    expect(iso(skipped)).toBe('2027-03-28T01:30:00Z'); // 1:30 does not exist: 2:30 BST
    const twice = zonedInstant({ year: 2027, month: 10, day: 31 }, 90, 'Europe/London');
    expect(iso(twice)).toBe('2027-10-31T00:30:00Z'); // the first 1:30
  });

  it('puts the nudge on the third local day, at the send time', () => {
    const sent = at('2027-03-26T09:00:04Z');
    const due = nextSlot(at('2027-03-29T05:00:00Z'), NINE, 'Europe/London', PREVIEW_MS, {
      at: sent,
      days: 3,
    });
    expect(iso(due)).toBe('2027-03-29T08:00:00Z');
    // Asked early, it still never goes before the third day.
    expect(iso(nextSlot(sent + 60_000, NINE, 'Europe/London', 0, { at: sent, days: 3 }))).toBe(
      '2027-03-29T08:00:00Z',
    );
  });

  it('crosses month and year ends', () => {
    expect(iso(nextSlot(at('2027-12-31T22:00:00Z'), NINE, 'UTC'))).toBe('2028-01-03T09:00:00Z');
    expect(
      iso(
        nextSlot(at('2027-12-30T10:00:00Z'), NINE, 'UTC', 0, {
          at: at('2027-12-30T09:00:00Z'),
          days: 3,
        }),
      ),
    ).toBe('2028-01-03T09:00:00Z');
  });

  it.each([30, 31])('keeps the February 1 nudge floor on January %i', (day) => {
    expect(
      iso(
        nextSlot(at(`2027-01-${day}T06:00:00Z`), NINE, 'UTC', PREVIEW_MS, {
          at: at('2027-01-29T09:00:00Z'),
          days: 3,
        }),
      ),
    ).toBe('2027-02-01T09:00:00Z');
  });

  it.each([
    ['2026-12-24T16:00:00Z', 'Europe/London', '2026-12-28T09:00:00Z'],
    ['2028-12-25T10:00:00Z', 'UTC', '2028-12-27T09:00:00Z'],
    ['2028-12-24T20:00:00Z', 'Asia/Colombo', '2028-12-27T03:30:00Z'],
    ['2027-12-30T20:00:00Z', 'UTC', '2027-12-31T09:00:00Z'],
    ['2026-12-31T20:00:00Z', 'Asia/Colombo', '2027-01-04T03:30:00Z'],
  ])('moves automatic sends from %s to an allowed morning in %s', (now, zone, due) => {
    expect(iso(nextSlot(at(now), NINE, zone))).toBe(due);
  });

  it('falls back to UTC for a zone it does not know', () =>
    expect(iso(nextSlot(at('2027-01-11T20:00:00Z'), NINE, 'Mars/Base'))).toBe(
      '2027-01-12T09:00:00Z',
    ));
});
