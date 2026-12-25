import { createHash, randomBytes } from 'node:crypto';
import type { MailApi } from '@/lib/http/mail-api';
import { buildMime } from './mime';
import type { MailMessage, SendOutcome } from './types';

/**
 * Gmail and Outlook, send-only. Neither asks to read mail, so neither can see replies: the rep is
 * asked before a nudge instead. Tokens pass through here and are never logged or put in an error.
 */
export type OAuthProviderId = 'google' | 'microsoft';
export type OAuthClient = { id: string; secret: string };
export type Tokens = {
  accessToken: string;
  /** Microsoft gives a new one at every refresh; Google only at sign-in. */
  refreshToken: string | null;
  expiresAt: number;
};

/** The provider said no for good: the rep has to sign in again. */
export class SignedOutError extends Error {
  constructor() {
    super('the mailbox needs signing in again');
    this.name = 'SignedOutError';
  }
}

const PROVIDERS = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    sendScope: 'https://www.googleapis.com/auth/gmail.send',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.send'],
    // Without both, Google gives no refresh token on a second sign-in.
    extra: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    sendScope: 'https://graph.microsoft.com/mail.send',
    scopes: [
      'openid',
      'email',
      'offline_access',
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.Send',
    ],
    extra: { prompt: 'select_account' },
  },
} as const;

const TIMEOUT_MS = 20_000;

export const newVerifier = () => randomBytes(32).toString('base64url');
const challenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export function authorizeUrl(
  provider: OAuthProviderId,
  input: { clientId: string; redirectUri: string; state: string; verifier: string },
): string {
  const p = PROVIDERS[provider];
  const url = new URL(p.authorize);
  for (const [key, value] of Object.entries({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: p.scopes.join(' '),
    state: input.state,
    code_challenge: challenge(input.verifier),
    code_challenge_method: 'S256',
    ...p.extra,
  }))
    url.searchParams.set(key, value);
  return url.toString();
}

const field = (json: unknown, name: string): unknown =>
  json && typeof json === 'object' ? (json as Record<string, unknown>)[name] : undefined;

async function tokenCall(
  http: MailApi,
  provider: OAuthProviderId,
  client: OAuthClient,
  form: Record<string, string>,
) {
  const { status, json } = await http({
    url: PROVIDERS[provider].token,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...form,
      client_id: client.id,
      client_secret: client.secret,
    }).toString(),
    timeoutMs: TIMEOUT_MS,
  });
  if (status === 200) {
    const accessToken = field(json, 'access_token');
    const refreshToken = field(json, 'refresh_token');
    const expiresIn = Number(field(json, 'expires_in'));
    if (typeof accessToken !== 'string') throw new Error('the sign-in answer had no token');
    return {
      json,
      tokens: {
        accessToken,
        refreshToken: typeof refreshToken === 'string' ? refreshToken : null,
        expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 0) * 1000,
      } satisfies Tokens,
    };
  }
  // Only these mean "for good". A wrong client secret or an outage must not sign everyone out.
  if (['invalid_grant', 'interaction_required'].includes(String(field(json, 'error'))))
    throw new SignedOutError();
  throw new Error(`the sign-in service answered ${status}`);
}

/** Turns the one-time code into tokens, and finds out which address they are for. */
export async function exchangeCode(
  http: MailApi,
  provider: OAuthProviderId,
  client: OAuthClient,
  input: { code: string; verifier: string; redirectUri: string },
): Promise<{ address: string; tokens: Tokens } | { refused: 'no_send_permission' | 'no_address' }> {
  const { json, tokens } = await tokenCall(http, provider, client, {
    grant_type: 'authorization_code',
    code: input.code,
    code_verifier: input.verifier,
    redirect_uri: input.redirectUri,
  });
  // People can untick a permission on the consent screen.
  const granted = String(field(json, 'scope') ?? '')
    .toLowerCase()
    .split(/\s+/);
  const wanted = PROVIDERS[provider].sendScope;
  const allowed = granted.some(
    (scope) => scope === wanted || (provider === 'microsoft' && scope === 'mail.send'),
  );
  if (!allowed || !tokens.refreshToken) return { refused: 'no_send_permission' };

  let address: unknown;
  if (provider === 'google') {
    // Straight from Google over TLS in answer to our own code, so it needs no signature check.
    const claims = jwtClaims(field(json, 'id_token'));
    address = field(claims, 'email_verified') === true ? field(claims, 'email') : null;
  } else {
    const me = await http({
      url: 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',
      method: 'GET',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      timeoutMs: TIMEOUT_MS,
    });
    if (me.status === 200) address = field(me.json, 'mail') ?? field(me.json, 'userPrincipalName');
  }
  return typeof address === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
    ? { address, tokens }
    : { refused: 'no_address' };
}

function jwtClaims(token: unknown): unknown {
  try {
    return JSON.parse(Buffer.from(String(token).split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export async function refreshTokens(
  http: MailApi,
  provider: OAuthProviderId,
  client: OAuthClient,
  refreshToken: string,
): Promise<Tokens> {
  const { tokens } = await tokenCall(http, provider, client, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  return tokens;
}

/**
 * One call. Neither service accepts an idempotency key, so any answer that is not clearly yes or
 * clearly no is `unsure`, and an unsure message is never sent again.
 */
export async function sendVia(
  http: MailApi,
  provider: OAuthProviderId,
  accessToken: string,
  message: MailMessage,
  now = new Date(),
): Promise<SendOutcome> {
  // Built first: a message that cannot be built was certainly not sent.
  let mime: Buffer;
  try {
    mime = Buffer.from(buildMime(message, now));
  } catch {
    return { status: 'not_sent', retry: false };
  }
  const google = provider === 'google';
  let answer: Awaited<ReturnType<MailApi>>;
  try {
    answer = await http({
      url: google
        ? 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'
        : 'https://graph.microsoft.com/v1.0/me/sendMail',
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': google ? 'application/json' : 'text/plain',
      },
      body: google ? JSON.stringify({ raw: mime.toString('base64url') }) : mime.toString('base64'),
      timeoutMs: TIMEOUT_MS,
    });
  } catch {
    return { status: 'unsure' };
  }
  const { status, json } = answer;
  if (status >= 200 && status < 300) {
    const id = field(json, 'id');
    return { status: 'sent', providerId: typeof id === 'string' ? id : null };
  }
  if (status === 401) return { status: 'signed_out' };
  if (status === 429) return { status: 'not_sent', retry: true };
  if (status === 403) {
    const why = JSON.stringify(json ?? '');
    if (/rateLimit|quota|dailyLimit/i.test(why)) return { status: 'not_sent', retry: true };
    if (/insufficient|scope/i.test(why)) return { status: 'signed_out' };
    return { status: 'not_sent', retry: false };
  }
  if (status >= 400 && status < 500 && status !== 408) return { status: 'not_sent', retry: false };
  return { status: 'unsure' };
}
