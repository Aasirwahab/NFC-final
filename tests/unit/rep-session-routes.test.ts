import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  serviceClient: vi.fn(),
  getRep: vi.fn(),
}));
vi.mock('@/lib/db/service', () => ({ serviceClient: m.serviceClient }));
vi.mock('@/lib/db/server', () => ({ getRep: m.getRep }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://app.example' } }));

import { POST as setChannel } from '@/app/api/sessions/[id]/channel/route';
import { POST as markMet } from '@/app/api/sessions/[id]/followup/met/route';
import { POST as markSent } from '@/app/api/sessions/[id]/followup/sent/route';
import { POST as requestDone } from '@/app/api/sessions/[id]/requests/[requestId]/done/route';

const id = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const context = { params: Promise.resolve({ id, requestId }) };
const routes = [
  ['channel', setChannel, JSON.stringify({ channel: 'email' })],
  ['followup/met', markMet, undefined],
  ['followup/sent', markSent, undefined],
  [`requests/${requestId}/done`, requestDone, undefined],
] as const;
const post = (
  path: string,
  body: string | undefined,
  headers: Record<string, string> = { origin: 'https://app.example' },
) =>
  new Request(`https://app.example/api/sessions/${id}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });

beforeEach(() => {
  vi.resetAllMocks();
  m.serviceClient.mockReturnValue({ rpc: m.rpc });
  m.getRep.mockResolvedValue({ userId: 'rep', confirmedEmail: 'rep@example.test' });
  m.rpc.mockResolvedValue({ data: true, error: null });
});

describe.each(routes)('POST /api/sessions/[id]/%s', (path, handler, body) => {
  it('refuses a signed-out request before Supabase is called', async () => {
    m.getRep.mockResolvedValue(null);
    const response = await handler(post(path, body), context);
    expect(response.status).toBe(401);
    expect(m.serviceClient).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['another origin', { origin: 'https://evil.example' }],
    ['no origin and no same-origin proof', {}],
    ['a cross-site fetch without an origin', { 'sec-fetch-site': 'cross-site' }],
  ])('refuses %s before Supabase is called', async (_name, headers) => {
    const response = await handler(post(path, body, headers), context);
    expect(response.status).toBe(403);
    expect(m.serviceClient).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('calls the database for the signed-in rep from the app’s own origin', async () => {
    const response = await handler(post(path, body), context);
    expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledOnce();
    expect(m.rpc.mock.calls[0]![1]).toMatchObject({ p_session_id: id, p_user_id: 'rep' });
  });
});
