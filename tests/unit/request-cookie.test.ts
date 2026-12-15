import { beforeEach, expect, it, vi } from 'vitest';
import { DELETE, POST } from '@/app/api/landing/[code]/answers/request/route';
import { REQUEST_CONSENT_VERSION } from '@/lib/domain/prospect-requests';

const set = vi.hoisted(() => vi.fn());
const jar = vi.hoisted(() => ({
  requests: undefined as string | undefined,
  answerHash: null as string | null,
  prefs: { v: 1, channels: ['linkedin', 'whatsapp', 'email'], phone_off: true } as unknown,
}));
const spend = vi.hoisted(() => vi.fn(async () => null));
const rpc = vi.hoisted(() =>
  vi.fn(
    async (): Promise<{
      data: Record<string, string | null> | null;
      error: { code: string; message?: string } | null;
    }> => ({
      data: { id: 'r1', kind: 'details', channel: 'whatsapp', best_time: null, status: 'open' },
      error: null,
    }),
  ),
);

vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/landing/contact', () => ({
  contactToken: () => 'c'.repeat(64),
  contactTokenHash: (t?: string) => (t ? 'h'.repeat(64) : null),
  noStore: {},
  prospectAnswerHash: () => jar.answerHash,
  queueContactAlert: async () => undefined,
  spendContactBucket: spend,
  prospectContactAccess: async () => ({
    resolved: {
      session: { id: 's1', user_id: 'u1' },
      rep: {
        timezone: 'Europe/London',
        get followupPrefs() {
          return jar.prefs;
        },
      },
      code: 'ABCDEFGH',
      screenQr: false,
    },
    cookieStore: {
      get: (k: string) =>
        k === 'prospect_requests' && jar.requests ? { value: jar.requests } : undefined,
      set,
    },
    db: { rpc },
  }),
}));

beforeEach(() => {
  set.mockReset();
  jar.requests = undefined;
  jar.answerHash = null;
  jar.prefs = { v: 1, channels: ['linkedin', 'whatsapp', 'email'], phone_off: true };
  spend.mockClear();
  rpc.mockClear();
});

it('scopes the requester cookie to the card path so /remove receives it too', async () => {
  const res = await POST(
    new Request('https://x/api/landing/ABCDEFGH/answers/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'details',
        channel: 'whatsapp',
        contact: '07712345678',
        consent: true,
        consentVersion: REQUEST_CONSENT_VERSION,
      }),
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );
  expect(res.status).toBe(200);
  expect(set).toHaveBeenCalledWith(
    'prospect_requests',
    expect.any(String),
    expect.objectContaining({ path: '/api/landing/ABCDEFGH', httpOnly: true }),
  );
});

const post = (body: unknown, contentType = 'application/json', acceptLanguage = 'en') =>
  POST(
    new Request('https://x/api/landing/ABCDEFGH/answers/request', {
      method: 'POST',
      headers: { 'content-type': contentType, 'accept-language': acceptLanguage },
      body: JSON.stringify(
        body && typeof body === 'object' && !('consentVersion' in body)
          ? { consentVersion: REQUEST_CONSENT_VERSION, ...body }
          : body,
      ),
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );

it('does not spend the card quota on a post that fails validation', async () => {
  expect((await post({ kind: 'nonsense' })).status).toBe(400);
  expect((await post({}, 'text/plain')).status).toBe(400);
  expect(spend).not.toHaveBeenCalled();
});

it.each([
  ['a stale version', { consentVersion: '2026-01-01-v0' }],
  ['no version', { consentVersion: undefined }],
])('answers 409 consent_changed for %s before quota or persistence', async (_n, version) => {
  const body = { kind: 'details', channel: 'whatsapp', contact: '07712345678', consent: true };
  const res = await post({ ...body, ...version });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: 'consent_changed' });
  expect(spend).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it('maps the database refusing a channel the rep just switched off to channel_not_offered', async () => {
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: 'P0001', message: 'channel_not_offered' },
  });
  const res = await post({
    kind: 'details',
    channel: 'whatsapp',
    contact: '07712345678',
    consent: true,
  });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'channel_not_offered' });
});

it('saves the visitor’s regional number in E.164 for the selected channel', async () => {
  const body = { kind: 'details', channel: 'whatsapp', contact: '050 123 4567', consent: true };
  expect((await post(body, 'application/json', 'ar-AE, en;q=0.8')).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith(
    'replace_prospect_request',
    expect.objectContaining({ p_channel: 'whatsapp', p_contact_value: '+971501234567' }),
  );
});

it('spends it for a valid post, and answers 429 when the quota is gone', async () => {
  const valid = { kind: 'details', channel: 'whatsapp', contact: '07712345678', consent: true };
  expect((await post(valid)).status).toBe(200);
  expect(spend).toHaveBeenCalledWith('ABCDEFGH');
  spend.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 }) as never,
  );
  expect((await post(valid)).status).toBe(429);
});

it('reissues a request cookie seen from the old narrow path at the card path', async () => {
  jar.requests = 'd'.repeat(64);
  const res = await POST(
    new Request('https://x/api/landing/ABCDEFGH/answers/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'details',
        channel: 'whatsapp',
        contact: '07712345678',
        consent: true,
        consentVersion: REQUEST_CONSENT_VERSION,
      }),
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );
  expect(res.status).toBe(200);
  expect(set).toHaveBeenCalledWith(
    'prospect_requests',
    'd'.repeat(64),
    expect.objectContaining({ path: '/api/landing/ABCDEFGH', maxAge: 60 * 60 * 24 * 30 }),
  );
});

const requestId = '11111111-1111-4111-8111-111111111111';
const withdrawnRequest = {
  id: requestId,
  kind: 'details',
  channel: 'whatsapp',
  best_time: null,
  status: 'withdrawn',
};
const storedRequest = {
  ...withdrawnRequest,
  requester_token_hash: 'h'.repeat(64),
  contact_value: '+447700900123',
};

const cancel = (id = requestId, contentType = 'application/json') =>
  DELETE(
    new Request('https://x/api/landing/ABCDEFGH/answers/request', {
      method: 'DELETE',
      headers: { 'content-type': contentType },
      body: JSON.stringify({ requestId: id }),
    }),
    { params: Promise.resolve({ code: 'ABCDEFGH' }) },
  );

it('withdraws with the resolved session and requester proof, returning only request status fields', async () => {
  jar.requests = 'd'.repeat(64);
  rpc.mockResolvedValueOnce({ data: storedRequest, error: null });
  rpc.mockResolvedValueOnce({ data: storedRequest, error: null });
  for (let i = 0; i < 2; i++) {
    const response = await cancel();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ request: withdrawnRequest });
  }
  expect(rpc).toHaveBeenLastCalledWith('withdraw_prospect_request', {
    p_session_id: 's1',
    p_request_id: requestId,
    p_requester_token_hash: 'h'.repeat(64),
    p_answer_token_hash: null,
  });
});

it('treats an all-null PostgREST composite result as not found', async () => {
  jar.requests = 'd'.repeat(64);
  rpc.mockResolvedValueOnce({
    data: Object.fromEntries(Object.keys(storedRequest).map((key) => [key, null])),
    error: null,
  });
  expect((await cancel()).status).toBe(404);
  expect(set).not.toHaveBeenCalled();
});

it('rejects withdrawal without either browser proof before calling the RPC', async () => {
  expect((await cancel()).status).toBe(404);
  expect(rpc).not.toHaveBeenCalled();
});

it('rejects an invalid request ID or content type before calling the RPC', async () => {
  jar.requests = 'd'.repeat(64);
  expect((await cancel('invalid-id')).status).toBe(400);
  expect((await cancel(requestId, 'text/plain')).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

it('returns unavailable on an RPC error', async () => {
  jar.requests = 'd'.repeat(64);
  rpc.mockResolvedValueOnce({ data: null, error: { code: '40001' } });
  expect((await cancel()).status).toBe(503);
  expect(set).not.toHaveBeenCalled();
});

it('accepts the answer proof alone without renewing a requester cookie', async () => {
  jar.answerHash = 'a'.repeat(64);
  rpc.mockResolvedValueOnce({ data: storedRequest, error: null });
  expect((await cancel()).status).toBe(200);
  expect(rpc).toHaveBeenCalledWith('withdraw_prospect_request', {
    p_session_id: 's1',
    p_request_id: requestId,
    p_requester_token_hash: null,
    p_answer_token_hash: jar.answerHash,
  });
  expect(set).not.toHaveBeenCalled();
});

it.each([
  ['a channel the rep has not switched on', 'call', '+442079460958', ['linkedin', 'email'], false],
  ['Call while Phone is off', 'call', '+442079460958', ['call', 'email'], true],
  ['Text, which reps no longer offer', 'text', '07712345678', ['whatsapp', 'email'], true],
  ['WhatsApp when the rep only offers email', 'whatsapp', '07712345678', ['email'], true],
])(
  'refuses %s with a clear 400 and spends no quota',
  async (_n, channel, contact, channels, off) => {
    jar.prefs = { v: 1, channels, phone_off: off };
    const res = await post({
      kind: channel === 'call' ? 'call' : 'details',
      channel,
      contact,
      consent: true,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'channel_not_offered' });
    expect(spend).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  },
);

it('accepts Call once the rep has Phone on, and a LinkedIn link when LinkedIn is offered', async () => {
  jar.prefs = { v: 1, channels: ['call', 'linkedin'], phone_off: false };
  expect(
    (await post({ kind: 'call', channel: 'call', contact: '+442079460958', consent: true })).status,
  ).toBe(200);
  expect(
    (
      await post({
        kind: 'details',
        channel: 'linkedin',
        contact: 'linkedin.com/in/tom-hargreaves',
        consent: true,
      })
    ).status,
  ).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith(
    'replace_prospect_request',
    expect.objectContaining({
      p_channel: 'linkedin',
      p_contact_value: 'https://www.linkedin.com/in/tom-hargreaves',
    }),
  );
});
