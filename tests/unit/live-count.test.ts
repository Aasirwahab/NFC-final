import { describe, expect, it } from 'vitest';
import { lastSeen } from '@/app/(app)/dashboard/live-count';

describe('the count last seen', () => {
  it('uses a kept count', () => expect(lastSeen('7', 3)).toBe(7));
  it.each([null, '', 'abc', 'NaN', '-2', '1e9', 'Infinity'])('ignores %s', (saved) =>
    expect(lastSeen(saved, 3)).toBe(3),
  );
});
