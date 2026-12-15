import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/insignar/pilot/route';

const state = vi.hoisted(() => ({ inserted: null as { id: string } | null }));
const upsert = vi.hoisted(() =>
  vi.fn(() => ({
    select: () => ({ maybeSingle: async () => ({ data: state.inserted, error: null }) }),
  })),
);
const sendEmail = vi.hoisted(() => vi.fn(async () => undefined));

const isNull = vi.hoisted(() => vi.fn(async () => ({ error: null })));
const eq = vi.hoisted(() => vi.fn(() => ({ is: isNull })));
const update = vi.hoisted(() => vi.fn(() => ({ eq })));
const checkRateLimit = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({ from: () => ({ upsert, update }) }),
}));
vi.mock('@/lib/env', () => ({ env: { STAFF_EMAILS: ['staff@insignar.test'] } }));
vi.mock('@/lib/email/mailer', () => ({ sendEmail, emailConfigured: () => true }));
vi.mock('@/lib/security/rate-limit', () => ({
  clientIp: () => '127.0.0.1',
  checkRateLimit,
}));

const submit = (body: unknown = { name: 'Maya', email: 'maya@calder.co', company: 'Calder' }) =>
  POST(
    new Request('https://x.test/api/insignar/pilot', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  checkRateLimit.mockReset().mockResolvedValue({ allowed: true });
  upsert.mockClear();
  sendEmail.mockClear();
  update.mockClear();
  eq.mockClear();
  isNull.mockClear();
});

it.each([null, [], 42, 'text'])('rejects a non-object request body %j', async (body) => {
  const res = await submit(body);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ ok: false, error: 'invalid_input' });
  expect(upsert).not.toHaveBeenCalled();
});

it('applies the main rate limit to a parsed request before it is validated', async () => {
  checkRateLimit.mockResolvedValue({ allowed: false });
  expect((await submit({})).status).toBe(429);
  expect(checkRateLimit).toHaveBeenCalledWith('earlyAccess', '127.0.0.1');
  expect(upsert).not.toHaveBeenCalled();
});

it('does not spend the main limit on malformed or honeypot requests', async () => {
  const bad = new Request('https://x.test/api/insignar/pilot', { method: 'POST', body: '{nope' });
  expect((await POST(bad)).status).toBe(400);
  expect((await submit([])).status).toBe(400);
  expect((await submit({ website: 'filled' })).status).toBe(200);
  expect(checkRateLimit).not.toHaveBeenCalledWith('earlyAccess', expect.anything());
  expect(checkRateLimit).toHaveBeenCalledWith('pilotMalformed', '127.0.0.1');
  expect(upsert).not.toHaveBeenCalled();
});

it('rate-limits a flood of malformed bodies on their own budget', async () => {
  checkRateLimit.mockImplementation(async (name: string) => ({
    allowed: name !== 'pilotMalformed',
  }));
  const bad = new Request('https://x.test/api/insignar/pilot', { method: 'POST', body: '{nope' });
  expect((await POST(bad)).status).toBe(429);
  expect((await submit()).status).toBe(200);
});

it('ignores a repeat email instead of overwriting the earlier request, and sends no alert', async () => {
  state.inserted = null;
  const res = await submit();
  expect(res.status).toBe(200);
  expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ email: 'maya@calder.co' }), {
    onConflict: 'email',
    ignoreDuplicates: true,
  });
  expect(sendEmail).not.toHaveBeenCalled();
});

it('records activity on a repeat pending request without touching approval fields', async () => {
  state.inserted = null;
  await submit();
  expect(update).toHaveBeenCalledWith({ updated_at: expect.any(String) });
  expect(eq).toHaveBeenCalledWith('email', 'maya@calder.co');
  expect(isNull).toHaveBeenCalledWith('approved_at', null);
});

it('does not touch updated_at for a brand-new request', async () => {
  state.inserted = { id: 'r2' };
  await submit();
  expect(update).not.toHaveBeenCalled();
});

it('alerts staff only for a new request', async () => {
  state.inserted = { id: 'r1' };
  expect((await submit()).status).toBe(200);
  expect(sendEmail).toHaveBeenCalled();
});
