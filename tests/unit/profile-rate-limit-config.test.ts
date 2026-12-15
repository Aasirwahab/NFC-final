import { expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

it('keeps cheap profile writes in a looser bucket than uploads and edits', async () => {
  const { LIMITS } = await import('@/lib/security/rate-limit');
  expect(LIMITS.profile).toEqual({ tokens: 30, window: '1 m' });
  expect(LIMITS.profileMinor.tokens).toBeGreaterThan(LIMITS.profile.tokens);
  expect(LIMITS.profileMinor.window).toBe(LIMITS.profile.window);
});

it('does not choke a booth on one Wi-Fi IP, while guessing one account stays slow', async () => {
  const { LIMITS } = await import('@/lib/security/rate-limit');
  expect(LIMITS.cardLeadIp.tokens).toBeGreaterThanOrEqual(300);
  expect(LIMITS.cardLeadCard.tokens).toBeLessThan(LIMITS.cardLeadIp.tokens);
  expect(LIMITS.authSignIn).toEqual({ tokens: 30, window: '1 m' });
  expect(LIMITS.authSignInEmail).toEqual({ tokens: 5, window: '15 m' });
});
