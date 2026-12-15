import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc }) }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'u', confirmedEmail: 'a@b.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example' } }));

import { POST } from '@/app/api/sessions/[id]/followup/sent/route';

const id = '11111111-1111-4111-8111-111111111111';
const call = () =>
  POST(new Request('http://t/x', { method: 'POST', headers: { origin: 'https://app.example' } }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  m.rpc.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/sessions/[id]/followup/sent', () => {
  it('is 409 followup_closed when the follow-up already has an outcome', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'followup_closed' } });
    const response = await call();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'followup_closed' });
  });

  it('still 500s on an unexpected database error, and 404s a missing follow-up', async () => {
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    expect((await call()).status).toBe(500);
    m.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect((await call()).status).toBe(404);
    m.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect((await call()).status).toBe(200);
  });
});

it('refuses a signed-in request from another origin before any RPC', async () => {
  const response = await POST(
    new Request('http://t/x', { method: 'POST', headers: { origin: 'https://evil.example' } }),
    { params: Promise.resolve({ id }) },
  );
  expect(response.status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
});
