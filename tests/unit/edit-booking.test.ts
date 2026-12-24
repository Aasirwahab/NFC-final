import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('offers manual booking regardless of the rep’s calendar URL', () => {
  const page = readFileSync('app/(app)/sessions/[id]/edit/page.tsx', 'utf8');
  expect(page).not.toContain('parseBookingUrl');
});
