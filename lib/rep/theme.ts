export const REP_THEME_COOKIE = 'insignar-theme';
export const REP_THEMES = ['light', 'dark', 'auto'] as const;
export type RepTheme = (typeof REP_THEMES)[number];

export function parseRepTheme(value: string | undefined): RepTheme {
  // Dark is the default (decision 2026-12-10); light and auto stay as choices in Setup.
  return value === 'light' || value === 'auto' ? value : 'dark';
}

export function repThemeCookie(theme: RepTheme, secure: boolean): string {
  return `${REP_THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
