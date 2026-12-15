import { afterEach, expect, it } from 'vitest';
import { formatInZone } from '@/lib/booking/upcoming';
import { instantFromLocalInput } from '@/lib/booking/local-time';

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

it('reads the field in the browser zone, whatever the profile zone is', () => {
  process.env.TZ = 'Asia/Dubai'; // the rep is travelling: 10:00 on their phone is 06:00 UTC
  const instant = instantFromLocalInput('2026-12-20T10:00');
  expect(instant).toBe('2026-12-20T06:00:00.000Z');
  // The saved label is in the profile zone, which here differs from the browser's.
  expect(formatInZone(instant, 'Europe/London')).toContain('06:00');
  expect(formatInZone(instant, 'Asia/Dubai')).toContain('10:00');
});
