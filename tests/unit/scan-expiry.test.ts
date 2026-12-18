import { it, expect } from 'vitest';
import { available, SCAN_TTL } from '@/lib/browser/scan-backup';
it('refuses expired, missing and out-of-window backups', () => {
  const now = 1000;
  const row = { image: new Blob(), expires: now + SCAN_TTL, profile: true };
  expect(available(row, now)).toBe(row);
  expect(available(row, now + SCAN_TTL - 1)).toBe(row);
  expect(available(row, now + SCAN_TTL)).toBeNull();
  expect(available(row, now - 1)).toBeNull();
  expect(available(undefined)).toBeNull();
});
