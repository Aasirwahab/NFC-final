import { describe, expect, it } from 'vitest';
import { open, optOutToken, readOptOutToken, seal } from '@/lib/mailbox/crypto';

const key = 'a-made-up-key-for-tests-only-0123456789';
const rep = '22222222-2222-4222-8222-222222222222';
const other = '99999999-9999-4999-8999-999999999999';
const hash = 'ab'.repeat(32);

describe('sealed tokens', () => {
  it('round-trip, never the same twice, and never readable', () => {
    const a = seal(key, 'mailbox-token', rep, 'refresh-abc');
    expect(a).toMatch(/^v1\./);
    expect(a).not.toContain('refresh-abc');
    expect(seal(key, 'mailbox-token', rep, 'refresh-abc')).not.toBe(a);
    expect(open(key, 'mailbox-token', rep, a)).toBe('refresh-abc');
  });
  it('open for nobody else', () => {
    const a = seal(key, 'mailbox-token', rep, 'refresh-abc');
    expect(open(key, 'mailbox-token', other, a)).toBeNull();
    expect(open(key, 'oauth-state', rep, a)).toBeNull();
    expect(open(`${key}x`, 'mailbox-token', rep, a)).toBeNull();
    expect(open(key, 'mailbox-token', rep, `${a.slice(0, -2)}AA`)).toBeNull();
    for (const bad of [null, undefined, '', 'refresh-abc', 'v1.', 'v1.AAAA'])
      expect(open(key, 'mailbox-token', rep, bad)).toBeNull();
  });
});

describe('opt-out tokens', () => {
  it('say which rep and address, and nothing a person can read', () => {
    const token = optOutToken(key, rep, hash);
    expect(readOptOutToken(key, token)).toEqual({ userId: rep, addressHash: hash });
  });
  it('refuse anything changed or made up', () => {
    const token = optOutToken(key, rep, hash);
    const flipped = (token[3] === 'A' ? 'B' : 'A') + token.slice(1);
    for (const bad of [flipped, token.slice(1), `${token}A`, '', '../x', 'A'.repeat(86)])
      expect(readOptOutToken(key, bad), bad).toBeNull();
    expect(readOptOutToken(`${key}x`, token)).toBeNull();
  });
});

it('rejects noncanonical encodings of a signed opt-out token', () => {
  const secret = 'made-up-test-key-only-1234567890';
  const token = optOutToken(secret, '22222222-2222-4222-8222-222222222222', 'ab'.repeat(32));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alias = token.slice(0, -1) + alphabet[alphabet.indexOf(token.at(-1)!) + 1];
  expect(Buffer.from(alias, 'base64url')).toEqual(Buffer.from(token, 'base64url'));
  expect(readOptOutToken(secret, alias)).toBeNull();
});
