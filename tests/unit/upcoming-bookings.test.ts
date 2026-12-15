import { describe, expect, it } from 'vitest';
import { formatInZone, upcomingBookings } from '@/lib/booking/upcoming';

const now = new Date('2026-12-08T09:00:00Z');
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  session_id: null as string | null,
  prospect_name: id,
  prospect_email: `${id}@x.co`,
  starts_at: '2026-12-08T14:30:00Z' as string | null,
  status: 'confirmed',
  ...over,
});
const none = { seeAllUnlinked: false };

describe('upcomingBookings', () => {
  it('keeps linked bookings, drops past, cancelled and undated ones, soonest first', () => {
    const rows = [
      row('late', { session_id: 's1', starts_at: '2026-12-09T10:00:00Z' }),
      row('soon', { session_id: 's2' }),
      row('past', { session_id: 's3', starts_at: '2026-12-08T08:00:00Z' }),
      row('gone', { session_id: 's4', status: 'cancelled' }),
      row('nodate', { session_id: 's5', starts_at: null }),
    ];
    expect(upcomingBookings(rows, now, none).map((b) => b.id)).toEqual(['soon', 'late']);
  });

  it('shows an unlinked booking only to staff, never to a rep by email match', () => {
    const rows = [row('ann'), row('bob')];
    expect(upcomingBookings(rows, now, none)).toEqual([]);
    expect(upcomingBookings(rows, now, { ...none, seeAllUnlinked: true })).toHaveLength(2);
  });
});

describe('formatInZone', () => {
  it('uses the rep zone and names it', () => {
    expect(formatInZone('2026-12-08T14:30:00Z', 'Europe/London')).toMatch(/14:30 GMT/);
    expect(formatInZone('2026-07-01T12:30:00Z', 'Europe/London')).toMatch(/13:30 (BST|GMT\+1)/);
    expect(formatInZone('2026-12-08T14:30:00Z', 'America/New_York')).toContain('09:30');
    expect(formatInZone('2026-12-08T14:30:00Z', 'Asia/Dubai')).toContain('18:30');
  });
  it('falls back to UTC for a missing or unknown zone', () => {
    expect(formatInZone('2026-12-08T14:30:00Z', null)).toMatch(/14:30 UTC/);
    expect(formatInZone('2026-12-08T14:30:00Z', 'Not/AZone')).toMatch(/14:30 UTC/);
  });
});
