import { expect, it } from 'vitest';
import { canonicalCardPath } from '@/lib/landing/canonical';

it('sends a lower-case link to the upper-case path, keeping the query', () => {
  expect(canonicalCardPath('abcdefgh', { src: 'nfc', t: ['1', '2'], skip: undefined })).toBe(
    '/c/ABCDEFGH?src=nfc&t=1&t=2',
  );
  expect(canonicalCardPath('abcdefgh', {})).toBe('/c/ABCDEFGH');
});

it('leaves canonical and invalid codes alone', () => {
  expect(canonicalCardPath('ABCDEFGH', { src: 'nfc' })).toBeNull();
  expect(canonicalCardPath('nope', {})).toBeNull();
});
