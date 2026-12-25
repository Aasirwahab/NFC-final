import { beforeEach, describe, expect, it, vi } from 'vitest';
import { optOutToken } from '@/lib/mailbox/crypto';

const key = 'a-made-up-key-for-tests-only-0123456789';
const m = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example' } as Record<string, unknown>,
  getRep: vi.fn(),
  repAction: vi.fn(),
  saveSettings: vi.fn(),
  optOut: vi.fn(),
  connected: vi.fn(),
  connectFake: vi.fn(),
  disconnect: vi.fn(),
  providers: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/db/server', () => ({ getRep: m.getRep, requireRep: m.getRep }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/autopilot/service', () => ({
  repAction: m.repAction,
  saveSettings: m.saveSettings,
  optOut: m.optOut,
  mailboxConnected: m.connected,
}));
vi.mock('@/lib/mailbox', () => ({
  availableProviders: m.providers,
  connectFake: m.connectFake,
  disconnect: m.disconnect,
  startConnect: vi.fn(),
  finishConnect: vi.fn(),
}));

import * as mailbox from '@/app/api/autopilot/mailbox/route';
import * as callback from '@/app/api/autopilot/mailbox/[provider]/callback/route';
import * as connect from '@/app/api/autopilot/mailbox/[provider]/connect/route';
import * as sends from '@/app/api/autopilot/sends/route';
import * as settings from '@/app/api/autopilot/settings/route';
import * as unsubscribe from '@/app/api/autopilot/unsubscribe/[token]/route';

const rep = '22222222-2222-4222-8222-222222222222';
const sessionId = '11111111-1111-4111-8111-111111111111';
const request = (body: unknown = {}, method = 'POST', origin = 'https://app.example') =>
  new Request('https://app.example/x', {
    method,
    headers: { origin, 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
const oneClick = (value = 'One-Click') =>
  new Request('https://app.example/x', {
    method: 'POST',
    body: new URLSearchParams({ 'List-Unsubscribe': value }),
  });
const provider = { params: Promise.resolve({ provider: 'google' }) };
const token = (value: string) => ({ params: Promise.resolve({ token: value }) });

beforeEach(() => {
  vi.clearAllMocks();
  m.env.AUTOPILOT_ENABLED = true;
  m.env.AUTOPILOT_SECRET_KEY = key;
  m.getRep.mockResolvedValue({
    userId: rep,
    email: 'sam@examplefleet.co.uk',
    confirmedEmail: 'sam@examplefleet.co.uk',
  });
  m.repAction.mockResolvedValue('ok');
  m.saveSettings.mockResolvedValue('ok');
  m.optOut.mockResolvedValue(true);
  m.providers.mockReturnValue([]);
});

describe('switched off', () => {
  it('every rep route is 404 before anything is read', async () => {
    m.env.AUTOPILOT_ENABLED = false;
    const answers = [
      await settings.POST(request({ enabled: true })),
      await sends.POST(request({ sessionId, action: 'stop' })),
      await mailbox.POST(request()),
      await mailbox.DELETE(request({}, 'DELETE')),
      await connect.GET(request(null, 'GET'), provider),
      await callback.GET(request(null, 'GET'), provider),
    ];
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(m.getRep).not.toHaveBeenCalled();
    expect(m.saveSettings).not.toHaveBeenCalled();
    expect(m.repAction).not.toHaveBeenCalled();
  });

  it('leaves the way out of an email already sent, and nothing without its token', async () => {
    m.env.AUTOPILOT_ENABLED = false;
    const valid = optOutToken(key, rep, 'ab'.repeat(32));
    expect((await unsubscribe.POST(oneClick(), token(valid))).status).toBe(204);
    expect(m.optOut).toHaveBeenCalledExactlyOnceWith(rep, 'ab'.repeat(32));
    expect((await unsubscribe.POST(oneClick(), token('A'.repeat(86)))).status).toBe(404);
    m.env.AUTOPILOT_SECRET_KEY = undefined;
    expect((await unsubscribe.POST(oneClick(), token(valid))).status).toBe(404);
    expect(m.optOut).toHaveBeenCalledOnce();
  });
});

describe('switched on', () => {
  it('opening the opt-out link does not opt out', async () => {
    const valid = optOutToken(key, rep, 'ab'.repeat(32));
    const response = await unsubscribe.GET(request(null, 'GET'), token(valid));
    expect(response.headers.get('location')).toBe(`https://app.example/u/${valid}`);
    expect(m.optOut).not.toHaveBeenCalled();
  });

  it('only honors the one-click POST field, including from multipart email clients', async () => {
    const valid = optOutToken(key, rep, 'ab'.repeat(32));
    for (const wrong of [request(), oneClick('Preview')])
      expect((await unsubscribe.POST(wrong, token(valid))).status).toBe(400);
    expect(m.optOut).not.toHaveBeenCalled();
    const form = new FormData();
    form.set('List-Unsubscribe', 'One-Click');
    const post = new Request('https://app.example/x', { method: 'POST', body: form });
    expect((await unsubscribe.POST(post, token(valid))).status).toBe(204);
    expect(m.optOut).toHaveBeenCalledOnce();
  });

  it('switches follow-ups on when the mailbox is connected in setup, not elsewhere', async () => {
    m.providers.mockReturnValue(['fake']);
    expect((await mailbox.POST(request({}))).status).toBe(200);
    expect(m.saveSettings).not.toHaveBeenCalled();
    expect((await mailbox.POST(request({ welcome: true }))).status).toBe(200);
    expect(m.saveSettings).toHaveBeenCalledExactlyOnceWith(rep, { enabled: true });
  });

  it('needs a signed-in rep and our own page', async () => {
    expect(
      (await sends.POST(request({ sessionId, action: 'stop' }, 'POST', 'https://evil.example')))
        .status,
    ).toBe(403);
    m.getRep.mockResolvedValue(null);
    expect((await sends.POST(request({ sessionId, action: 'stop' }))).status).toBe(401);
    expect(m.repAction).not.toHaveBeenCalled();
  });

  it('acts as the signed-in rep, and only with a version when a message could go', async () => {
    expect((await sends.POST(request({ sessionId, action: 'stop' }))).status).toBe(200);
    expect(m.repAction).toHaveBeenCalledWith(rep, { sessionId, kind: 'first', action: 'stop' });
    for (const action of ['approve', 'clear', 'release', 'no_reply', 'retry', 'mark_sent'])
      expect((await sends.POST(request({ sessionId, action }))).status, action).toBe(400);
    expect(
      (
        await sends.POST(
          request({ sessionId, action: 'edit', version: 1, subject: 'x', body: ' ' }),
        )
      ).status,
    ).toBe(400);
    expect((await sends.POST(request({ sessionId, action: 'stop', userId: 'x' }))).status).toBe(
      400,
    );
  });

  it.each([
    ['gone', 404],
    ['sending', 409],
    ['sent', 409],
    ['changed', 409],
  ])('says %s', async (result, status) => {
    m.repAction.mockResolvedValue(result);
    const response = await sends.POST(request({ sessionId, action: 'stop' }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: result });
  });

  it('will not switch on without a mailbox', async () => {
    m.saveSettings.mockResolvedValue('mailbox_needed');
    expect((await settings.POST(request({ enabled: true }))).status).toBe(409);
    expect((await settings.POST(request({ sendMinute: 1440 }))).status).toBe(400);
    expect((await settings.POST(request({}))).status).toBe(400);
  });

  it('has no test mailbox unless this is local work', async () => {
    expect((await mailbox.POST(request())).status).toBe(404);
    expect(m.connectFake).not.toHaveBeenCalled();
    m.providers.mockReturnValue(['fake']);
    expect((await mailbox.POST(request())).status).toBe(200);
  });
});

it('keeps OAuth codes and unsubscribe tokens out of Next request logs', async () => {
  const { default: config } = await import('@/next.config');
  const incoming = config.logging && config.logging.incomingRequests;
  const ignore = typeof incoming === 'object' ? (incoming.ignore ?? []) : [];
  for (const path of [
    '/api/autopilot/mailbox/google/callback?code=fake-code',
    '/api/autopilot/mailbox/microsoft/callback?code=fake-code',
    '/u/fake-token',
    '/api/autopilot/unsubscribe/fake-token',
  ]) {
    expect(
      ignore.some((pattern) => pattern.test(path)),
      path,
    ).toBe(true);
  }
  expect(ignore.some((pattern) => pattern.test('/dashboard'))).toBe(false);
});
