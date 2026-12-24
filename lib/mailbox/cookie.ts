import type { OAuthProviderId } from './providers';

/** The half-finished sign-in, kept in the rep's own browser for ten minutes. */
export const oauthCookie = (provider: OAuthProviderId) => ({
  name: `autopilot_${provider}`,
  path: `/api/autopilot/mailbox/${provider}/callback`,
});
export const isOAuthProvider = (value: string): value is OAuthProviderId =>
  value === 'google' || value === 'microsoft';
