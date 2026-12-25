import 'server-only';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { callMailApi } from '@/lib/http/mail-api';
import { open, seal } from './crypto';
import { senderWarning } from './dns-checks';
import { fakeMailboxAllowed, openFakeMailbox } from './fake';
import {
  authorizeUrl,
  exchangeCode,
  newVerifier,
  refreshTokens,
  sendVia,
  SignedOutError,
  type OAuthClient,
  type OAuthProviderId,
  type Tokens,
} from './providers';
import type { Mailbox, MailboxProviderId } from './types';

/** The rep's mailbox connection: signing in, keeping it signed in, opening it to send. */

export type Connection = {
  provider: MailboxProviderId;
  address: string;
  status: 'connected' | 'disconnected';
  senderWarning?: string | null;
};

function client(provider: OAuthProviderId): OAuthClient | null {
  const [id, secret] =
    provider === 'google'
      ? [env.GOOGLE_MAIL_CLIENT_ID, env.GOOGLE_MAIL_CLIENT_SECRET]
      : [env.MICROSOFT_MAIL_CLIENT_ID, env.MICROSOFT_MAIL_CLIENT_SECRET];
  return id && secret ? { id, secret } : null;
}

const secretKey = () => {
  if (!env.AUTOPILOT_SECRET_KEY) throw new Error('AUTOPILOT_SECRET_KEY is not set');
  return env.AUTOPILOT_SECRET_KEY;
};

/** What this deployment can connect. Anything missing a key is simply not offered. */
export function availableProviders(): MailboxProviderId[] {
  const oauth = (['google', 'microsoft'] as const).filter((id) => client(id));
  return fakeMailboxAllowed(env) ? [...oauth, 'fake'] : oauth;
}

export async function getConnection(userId: string): Promise<Connection | null> {
  const { data, error } = await serviceClient()
    .from('mailbox_connections')
    .select('provider, address, status, sender_auth')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('mailbox read failed');
  if (!data) return null;
  const { sender_auth, ...connection } = data;
  return {
    ...connection,
    senderWarning: senderWarning(
      sender_auth && typeof sender_auth === 'object' && !Array.isArray(sender_auth)
        ? sender_auth
        : null,
    ),
  } as Connection;
}

const tokenContext = (userId: string, provider: string) => `${userId}:${provider}`;

function sealedTokens(context: string, tokens: Tokens | null) {
  const sealed = (value: string | null | undefined) =>
    value ? seal(secretKey(), 'mailbox-token', context, value) : null;
  return {
    refresh_token_cipher: sealed(tokens?.refreshToken),
    access_token_cipher: sealed(tokens?.accessToken),
    access_expires_at: tokens ? new Date(tokens.expiresAt).toISOString() : null,
  };
}

const connectionContext = (userId: string, provider: string, address: string, id: string) =>
  JSON.stringify([userId, provider, address, id]);

async function saveConnection(
  userId: string,
  provider: MailboxProviderId,
  address: string,
  tokens: Tokens | null,
) {
  const id = randomUUID();
  const { error } = await serviceClient()
    .from('mailbox_connections')
    .upsert({
      connection_id: id,
      user_id: userId,
      provider,
      address,
      status: 'connected',
      sender_checked_at: null,
      sender_auth: null,
      ...sealedTokens(connectionContext(userId, provider, address, id), tokens),
    });
  if (error) throw new Error('mailbox save failed');
}

export async function connectFake(userId: string, address: string) {
  if (!fakeMailboxAllowed(env))
    throw new Error('the fake mailbox is for tests and local work only');
  await saveConnection(userId, 'fake', address, null);
}

export async function disconnect(userId: string) {
  const { error } = await serviceClient()
    .from('mailbox_connections')
    .delete()
    .eq('user_id', userId);
  if (error) throw new Error('mailbox delete failed');
}

// ------------------------------------------------------------------ signing in

const STATE_MS = 10 * 60_000;
/** The exact address registered with each provider. Never built from the request. */
export const redirectUri = (provider: OAuthProviderId) =>
  new URL(`/api/autopilot/mailbox/${provider}/callback`, env.NEXT_PUBLIC_APP_URL).toString();

/**
 * Where to send the rep, and what to keep in their browser meanwhile: the state and the PKCE
 * verifier, encrypted and bound to this rep and provider, so another person's half-finished sign-in
 * can never be completed into this account.
 */
export function startConnect(userId: string, provider: OAuthProviderId, now = Date.now()) {
  const oauth = client(provider);
  if (!oauth) return null;
  const state = newVerifier();
  const verifier = newVerifier();
  return {
    url: authorizeUrl(provider, {
      clientId: oauth.id,
      redirectUri: redirectUri(provider),
      state,
      verifier,
    }),
    cookie: seal(
      secretKey(),
      'oauth-state',
      tokenContext(userId, provider),
      JSON.stringify({ state, verifier, until: now + STATE_MS }),
    ),
    maxAgeSeconds: STATE_MS / 1000,
  };
}

export type ConnectResult = 'connected' | 'expired' | 'no_send_permission' | 'no_address';

export async function finishConnect(
  userId: string,
  provider: OAuthProviderId,
  input: { code: string; state: string; cookie: string | undefined },
  http = callMailApi,
  now = Date.now(),
): Promise<ConnectResult> {
  const oauth = client(provider);
  if (!oauth) return 'expired';
  const kept = open(secretKey(), 'oauth-state', tokenContext(userId, provider), input.cookie);
  if (!kept) return 'expired';
  const { state, verifier, until } = JSON.parse(kept) as {
    state: string;
    verifier: string;
    until: number;
  };
  const given = Buffer.from(input.state);
  const expected = Buffer.from(state);
  if (now > until || given.length !== expected.length || !timingSafeEqual(given, expected))
    return 'expired';
  const result = await exchangeCode(http, provider, oauth, {
    code: input.code,
    verifier,
    redirectUri: redirectUri(provider),
  });
  if ('refused' in result) return result.refused;
  await saveConnection(userId, provider, result.address, result.tokens);
  return 'connected';
}

// ------------------------------------------------------------------ opening it to send

/** Signed in with enough time left for the call. */
const FRESH_MS = 2 * 60_000;

/** Ready to send, or null when the rep must sign in again. A passing fault throws. */
export async function openMailbox(
  userId: string,
  http = callMailApi,
): Promise<(Mailbox & { connectionId: string }) | null> {
  const { data: row, error } = await serviceClient()
    .from('mailbox_connections')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('mailbox read failed');
  if (!row || row.status !== 'connected') return null;
  if (row.provider === 'fake')
    return { ...openFakeMailbox(row.address, env), connectionId: row.connection_id };

  const provider = row.provider as OAuthProviderId;
  const oauth = client(provider);
  if (!oauth) throw new Error(`${provider} mail is not set up on this deployment`);
  const context = connectionContext(userId, provider, row.address, row.connection_id);
  let access = open(secretKey(), 'mailbox-token', context, row.access_token_cipher);
  if (
    !access ||
    Date.parse(row.access_expires_at ?? '') < Date.now() + FRESH_MS ||
    !row.access_expires_at
  ) {
    const refresh = open(secretKey(), 'mailbox-token', context, row.refresh_token_cipher);
    if (!refresh) return null;
    try {
      const tokens = await refreshTokens(http, provider, oauth, refresh);
      access = tokens.accessToken;
      // Only update the connection and refresh token this call started with.
      const { data: kept, error: saveError } = await serviceClient()
        .from('mailbox_connections')
        .update(
          sealedTokens(context, {
            ...tokens,
            refreshToken: tokens.refreshToken ?? refresh,
          }),
        )
        .eq('user_id', userId)
        .eq('connection_id', row.connection_id)
        .eq('refresh_token_cipher', row.refresh_token_cipher!)
        .eq('status', 'connected')
        .select('user_id');
      if (saveError) throw new Error('mailbox save failed');
      if (!kept?.length) throw new Error('mailbox changed during refresh');
    } catch (caught) {
      if (caught instanceof SignedOutError) {
        // A concurrent refresh can rotate this credential without replacing the connection.
        // Only disconnect if the rejected token is still current.
        const { data, error } = await serviceClient()
          .from('mailbox_connections')
          .update({ status: 'disconnected' })
          .eq('user_id', userId)
          .eq('connection_id', row.connection_id)
          .eq('refresh_token_cipher', row.refresh_token_cipher!)
          .eq('status', 'connected')
          .select('user_id');
        if (error || !data?.length) throw new Error('mailbox changed during refresh');
        return null;
      }
      throw caught;
    }
  }
  const token = access;
  return {
    connectionId: row.connection_id,
    address: row.address,
    capabilities: { seesReplies: false },
    send: (message) => sendVia(http, provider, token, message),
  };
}
