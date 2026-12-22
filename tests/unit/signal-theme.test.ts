import { expect, it } from 'vitest';
import { parseRepTheme, repThemeCookie } from '@/lib/rep/theme';

it('defaults to Light when the cookie is absent or invalid', () => {
  expect(parseRepTheme(undefined)).toBe('light');
  expect(parseRepTheme('invalid')).toBe('light');
});

it.each(['light', 'dark', 'auto'] as const)('round-trips the %s preference', (theme) => {
  const cookie = repThemeCookie(theme, true);
  expect(cookie).toBe(`insignar-theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`);
  expect(parseRepTheme(cookie.split(';')[0]?.split('=')[1])).toBe(theme);
});

it('can persist the preference over local HTTP', () => {
  expect(repThemeCookie('dark', false)).not.toContain('Secure');
});
