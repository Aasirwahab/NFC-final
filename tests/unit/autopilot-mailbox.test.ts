import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeMailboxAllowed, newOutbox, openFakeMailbox } from '@/lib/mailbox/fake';
import { callMailApi, type MailApi, type MailApiRequest } from '@/lib/http/mail-api';
import { buildMime } from '@/lib/mailbox/mime';
import { exchangeCode, refreshTokens, sendVia, SignedOutError } from '@/lib/mailbox/providers';
import type { MailMessage } from '@/lib/mailbox/types';

const m = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_APP_URL: 'https://app.example',
    NODE_ENV: 'test',
    AUTOPILOT_SECRET_KEY: 'a-made-up-key-for-tests-only-0123456789',
    GOOGLE_MAIL_CLIENT_ID: 'gid' as string | undefined,
    GOOGLE_MAIL_CLIENT_SECRET: 'gsecret' as string | undefined,
    MICROSOFT_MAIL_CLIENT_ID: undefined as string | undefined,
    MICROSOFT_MAIL_CLIENT_SECRET: undefined as string | undefined,
    AUTOPILOT_FAKE_MAILBOX: false,
  },
  saved: [] as Record<string, unknown>[],
  saveError: null as string | null,
}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { ...m.saved[0] }, error: null }) }),
      }),
      update: (patch: Record<string, unknown>) => {
        const filters = new Map<string, unknown>();
        const query = {
          eq(key: string, value: unknown) {
            filters.set(key, value);
            return query;
          },
          async select() {
            const row = m.saved[0]!;
            const matches = [...filters].every(([key, value]) => row[key] === value);
            if (matches) Object.assign(row, patch);
            return { data: matches ? [row] : [], error: null };
          },
        };
        return query;
      },
      upsert: async (row: Record<string, unknown>) => {
        m.saved.push(row);
        return { error: m.saveError ? { message: m.saveError } : null };
      },
    }),
  }),
}));

import {
  availableProviders,
  connectFake,
  finishConnect,
  openMailbox,
  startConnect,
} from '@/lib/mailbox';

const message: MailMessage = {
  from: { name: 'Sam Rivera', address: 'sam@examplefleet.co.uk' },
  to: 'tom.smith@buildrite.co.uk',
  subject: 'Good to meet you',
  text: 'Hi Tom,\n\nHello.',
  html: '<p>Hi Tom,</p>',
  messageId: '<1@examplefleet.co.uk>',
  inReplyTo: null,
  headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
};
const answering = (status: number, json: unknown = null) => {
  const calls: MailApiRequest[] = [];
  const http: MailApi = async (request) => {
    calls.push(request);
    return { status, json };
  };
  return { http, calls };
};
const client = { id: 'gid', secret: 'gsecret' };

describe('what an answer means', () => {
  it.each([
    [200, { id: 'abc' }, { status: 'sent', providerId: 'abc' }],
    [202, null, { status: 'sent', providerId: null }],
    [400, {}, { status: 'not_sent', retry: false }],
    [401, {}, { status: 'signed_out' }],
    [
      403,
      { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
      { status: 'not_sent', retry: true },
    ],
    [403, { error: { status: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' } }, { status: 'signed_out' }],
    [403, { error: 'domainPolicy' }, { status: 'not_sent', retry: false }],
    [429, {}, { status: 'not_sent', retry: true }],
    // It may have left: never tried again.
    [408, {}, { status: 'unsure' }],
    [500, {}, { status: 'unsure' }],
    [503, {}, { status: 'unsure' }],
  ])('%s %j', async (status, json, expected) => {
    for (const provider of ['google', 'microsoft'] as const)
      expect(await sendVia(answering(status, json).http, provider, 't', message)).toEqual(expected);
  });

  it('a timeout is unsure, a message that cannot be built never left', async () => {
    const dead: MailApi = () => Promise.reject(new Error('timeout'));
    expect(await sendVia(dead, 'google', 't', message)).toEqual({ status: 'unsure' });
    const { http, calls } = answering(200);
    expect(await sendVia(http, 'google', 't', { ...message, to: 'a@b.co, c@d.co' })).toEqual({
      status: 'not_sent',
      retry: false,
    });
    expect(calls).toEqual([]);
  });

  it('uses only the listed hosts, once, with the token in the header alone', async () => {
    for (const provider of ['google', 'microsoft'] as const) {
      const { http, calls } = answering(200);
      await sendVia(http, provider, 'secret-token', message);
      expect(calls).toHaveLength(1);
      expect(new URL(calls[0]!.url).hostname).toBe(
        provider === 'google' ? 'gmail.googleapis.com' : 'graph.microsoft.com',
      );
      expect(calls[0]!.url + calls[0]!.body).not.toContain('secret-token');
    }
  });
});

describe('the message on the wire', () => {
  it('cannot be given extra headers through a name, subject or address', () => {
    const mime = buildMime(
      {
        ...message,
        from: { name: 'Sam"\r\nBcc: x@y.co', address: 'sam@examplefleet.co.uk' },
        subject: 'Hi\r\nBcc: x@y.co',
      },
      new Date(0),
    );
    expect(mime.split('\r\n\r\n')[0]).not.toMatch(/^Bcc:/m);
    for (const to of ['a@b.co\r\nBcc: x@y.co', 'a@b.co,c@d.co', 'Tom <a@b.co>'])
      expect(() => buildMime({ ...message, to }, new Date(0))).toThrow('not a plain email address');
  });
  it('keeps other alphabets readable and short enough per line', () => {
    const mime = buildMime({ ...message, subject: 'Zoë Müller 王伟 '.repeat(12) }, new Date(0));
    const [, subject] = /^Subject: ([\s\S]*?)\r\n(?=\S)/m.exec(mime)!;
    const words = [...subject!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    expect(words.map((w) => Buffer.from(w[1]!, 'base64').toString()).join('')).toBe(
      'Zoë Müller 王伟 '.repeat(12).trim(),
    );
    expect(Math.max(...mime.split('\r\n').map((line) => line.length))).toBeLessThanOrEqual(76 + 9);
  });
  it('threads a reminder under the first message', () =>
    expect(buildMime({ ...message, inReplyTo: '<0@x.co>' }, new Date(0))).toContain(
      'In-Reply-To: <0@x.co>\r\nReferences: <0@x.co>',
    ));
});

describe('signing in', () => {
  const rep = '22222222-2222-4222-8222-222222222222';
  const idToken = (claims: object) =>
    `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
  const good = {
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    expires_in: 3600,
    scope: 'openid email https://www.googleapis.com/auth/gmail.send',
    id_token: idToken({ email: 'sam@examplefleet.co.uk', email_verified: true }),
  };
  beforeEach(() => {
    m.saved.length = 0;
  });

  it('asks only to send, with state, PKCE and the exact address', () => {
    const { url, cookie } = startConnect(rep, 'google')!;
    const q = new URL(url).searchParams;
    expect(q.get('redirect_uri')).toBe('https://app.example/api/autopilot/mailbox/google/callback');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
    expect(q.get('state')!.length).toBeGreaterThanOrEqual(43);
    expect(cookie).not.toContain(q.get('state')!);
  });

  it('stores tokens only encrypted, for the rep who started it', async () => {
    const { url, cookie } = startConnect(rep, 'google')!;
    const state = new URL(url).searchParams.get('state')!;
    const { http, calls } = answering(200, good);
    expect(await finishConnect(rep, 'google', { code: 'c', state, cookie }, http)).toBe(
      'connected',
    );
    const form = new URLSearchParams(calls[0]!.body);
    expect(form.get('code_verifier')).toBeTruthy();
    expect(form.get('redirect_uri')).toBe(
      'https://app.example/api/autopilot/mailbox/google/callback',
    );
    expect(m.saved[0]).toMatchObject({
      user_id: rep,
      address: 'sam@examplefleet.co.uk',
      status: 'connected',
    });
    expect(JSON.stringify(m.saved)).not.toMatch(/access-1|refresh-1/);
    expect(m.saved[0]!.refresh_token_cipher).toMatch(/^v1\./);
  });

  it('does not disconnect a rotated mailbox when the old token is rejected late', async () => {
    const { url, cookie } = startConnect(rep, 'google')!;
    const state = new URL(url).searchParams.get('state')!;
    const initial = answering(200, { ...good, expires_in: 1 });
    await finishConnect(rep, 'google', { code: 'c', state, cookie }, initial.http);
    const late = openMailbox(rep, async () => {
      const rotate = answering(200, { ...good, refresh_token: 'new-refresh' });
      expect(await openMailbox(rep, rotate.http)).toBeTruthy();
      return { status: 400, json: { error: 'invalid_grant' } };
    });
    await expect(late).rejects.toThrow('mailbox changed during refresh');
    expect(m.saved[0]?.status).toBe('connected');
    m.saved[0]!.access_expires_at = new Date(0).toISOString();
    await expect(
      openMailbox(rep, answering(400, { error: 'invalid_grant' }).http),
    ).resolves.toBeNull();
    expect(m.saved[0]?.status).toBe('disconnected');
  });

  it('refuses a wrong state, another rep, a late or a missing cookie, before any call', async () => {
    const { url, cookie } = startConnect(rep, 'google')!;
    const state = new URL(url).searchParams.get('state')!;
    const { http, calls } = answering(200, good);
    const other = '99999999-9999-4999-8999-999999999999';
    expect(await finishConnect(rep, 'google', { code: 'c', state: 'x', cookie }, http)).toBe(
      'expired',
    );
    expect(await finishConnect(other, 'google', { code: 'c', state, cookie }, http)).toBe(
      'expired',
    );
    expect(await finishConnect(rep, 'google', { code: 'c', state, cookie: undefined }, http)).toBe(
      'expired',
    );
    expect(
      await finishConnect(
        rep,
        'google',
        { code: 'c', state, cookie },
        http,
        Date.now() + 11 * 60_000,
      ),
    ).toBe('expired');
    expect(calls).toEqual([]);
    expect(m.saved).toEqual([]);
  });

  it('needs the send permission, a lasting token and a verified address', async () => {
    const input = { code: 'c', verifier: 'v', redirectUri: 'r' };
    const run = (json: object) => exchangeCode(answering(200, json).http, 'google', client, input);
    expect(await run({ ...good, scope: 'openid email' })).toEqual({
      refused: 'no_send_permission',
    });
    expect(await run({ ...good, refresh_token: undefined })).toEqual({
      refused: 'no_send_permission',
    });
    expect(
      await run({ ...good, id_token: idToken({ email: 'x@y.co', email_verified: false }) }),
    ).toEqual({ refused: 'no_address' });
  });

  it('signs out only when the provider says it is over', async () => {
    await expect(
      refreshTokens(answering(400, { error: 'invalid_grant' }).http, 'google', client, 'r'),
    ).rejects.toBeInstanceOf(SignedOutError);
    for (const [status, error] of [
      [401, 'invalid_client'],
      [500, 'server_error'],
    ] as const) {
      const failed = refreshTokens(
        answering(status, { error }).http,
        'google',
        client,
        'refresh-secret',
      );
      await expect(failed).rejects.not.toBeInstanceOf(SignedOutError);
      await expect(failed).rejects.not.toThrow(/refresh-secret|gsecret/);
    }
  });

  it('offers only what has its keys', () => expect(availableProviders()).toEqual(['google']));
});

describe('the fake mailbox', () => {
  it('is refused in production and on any deployment', () => {
    const on = { AUTOPILOT_FAKE_MAILBOX: true };
    expect(fakeMailboxAllowed({ ...on, NODE_ENV: 'development' })).toBe(true);
    for (const vars of [
      { ...on, NODE_ENV: 'production' },
      { ...on, NODE_ENV: 'test', VERCEL_ENV: 'production' },
      { ...on, NODE_ENV: 'test', VERCEL_ENV: 'preview' },
      { NODE_ENV: 'test' },
    ]) {
      expect(fakeMailboxAllowed(vars)).toBe(false);
      expect(() => openFakeMailbox('a@b.co', vars, newOutbox())).toThrow('local work only');
    }
  });
});

describe('the network call (stubbed: no real service)', () => {
  const stub = vi.fn();
  const call = (url: string) =>
    callMailApi({
      url,
      method: 'POST',
      headers: { authorization: 'Bearer secret-token' },
      body: 'private words',
      timeoutMs: 5,
    });
  beforeEach(() => {
    stub.mockReset();
    vi.stubGlobal('fetch', stub);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reaches only the four mail hosts, over https', async () => {
    for (const url of [
      'http://gmail.googleapis.com/x',
      'https://gmail.googleapis.com:8443/x',
      'https://gmail.googleapis.com.evil.example/x',
      'https://evil.example/gmail.googleapis.com',
      'https://www.linkedin.com/x',
    ])
      await expect(call(url), url).rejects.toMatchObject({ reason: 'host_not_allowed' });
    expect(stub).not.toHaveBeenCalled();
  });

  it('never follows a redirect, always has a deadline, and passes any status back', async () => {
    stub.mockResolvedValue(new Response('{"error":"invalid_grant"}', { status: 400 }));
    expect(await call('https://oauth2.googleapis.com/token')).toEqual({
      status: 400,
      json: { error: 'invalid_grant' },
    });
    expect(stub.mock.calls[0]![1]).toMatchObject({ redirect: 'error', cache: 'no-store' });
    expect(stub.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    stub.mockResolvedValue(new Response('<html>', { status: 502 }));
    expect(await call('https://graph.microsoft.com/x')).toEqual({ status: 502, json: null });
  });

  it('says nothing private when it fails', async () => {
    stub.mockRejectedValue(new Error('secret-token private words https://graph.microsoft.com/x'));
    const failed = call('https://graph.microsoft.com/x');
    await expect(failed).rejects.toMatchObject({ reason: 'network', message: 'network error' });
    stub.mockImplementation(
      (_url, { signal }: RequestInit) =>
        new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
    );
    await expect(call('https://graph.microsoft.com/x')).rejects.toMatchObject({
      reason: 'timeout',
      message: 'mail API timed out',
    });
  });
});

it('does not expose database diagnostics when saving a mailbox fails', async () => {
  m.env.AUTOPILOT_FAKE_MAILBOX = true;
  m.saveError = 'database details included fake-token and fake-private-address@example.com';
  try {
    await expect(connectFake('a-rep', 'rep@example.com')).rejects.toThrow(/^mailbox save failed$/);
  } finally {
    m.saveError = null;
    m.env.AUTOPILOT_FAKE_MAILBOX = false;
  }
});
