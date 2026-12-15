import { expect, it } from 'vitest';
import { isMalformedSessionPath } from '@/lib/domain/ids';

it('flags session paths whose id is not a uuid', () => {
  const id = '0b9c1f3e-5d2a-4c6b-8e7f-1a2b3c4d5e6f';
  expect(isMalformedSessionPath('/sessions/bad-id/edit')).toBe(true);
  expect(isMalformedSessionPath('/sessions/%E0%A4%A/edit')).toBe(true);
  expect(isMalformedSessionPath(`/sessions/${id}/edit`)).toBe(false);
  expect(isMalformedSessionPath(`/sessions/${id}`)).toBe(false);
  expect(isMalformedSessionPath('/sessions')).toBe(false);
  expect(isMalformedSessionPath('/settings')).toBe(false);
});
