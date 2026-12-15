import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { isPwnedPassword, type RangeLookup } from '@/lib/auth/pwned';

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex').toUpperCase();

/** A fake range API that answers with the given lines and records the prefix it was asked for. */
const rangeApi = (lines: string[]) => vi.fn<RangeLookup>(async () => lines.join('\r\n'));

it('asks only for the 5-character hash prefix, never the password or the full hash', async () => {
  const pw = 'correct horse battery staple';
  const api = rangeApi([]);
  await isPwnedPassword(pw, api);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith(sha1(pw).slice(0, 5));
});

it('is true when the suffix is listed with a count', async () => {
  const h = sha1('password123');
  expect(
    await isPwnedPassword('password123', rangeApi(['00000AAAA:3', `${h.slice(5)}:251682`])),
  ).toBe(true);
});

it('ignores padding lines (count 0) and other suffixes', async () => {
  const h = sha1('a-unique-password-for-tests');
  expect(
    await isPwnedPassword(
      'a-unique-password-for-tests',
      rangeApi([`${h.slice(5)}:0`, 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:9']),
    ),
  ).toBe(false);
});

it('fails open (null) when the service errors or is unreachable', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const down = vi.fn<RangeLookup>(async () => {
    throw new Error('HTTP 503');
  });
  expect(await isPwnedPassword('anything-at-all', down)).toBeNull();
});
