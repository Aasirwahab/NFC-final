export const REP_THEME_COOKIE = 'insignar-theme';
export const REP_THEMES = ['light', 'dark', 'auto'] as const;
export type RepTheme = (typeof REP_THEMES)[number];

export function parseRepTheme(value: string | undefined): RepTheme {
  return value === 'dark' || value === 'auto' ? value : 'light';
}

export function repThemeCookie(theme: RepTheme, secure: boolean): string {
  return `${REP_THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
