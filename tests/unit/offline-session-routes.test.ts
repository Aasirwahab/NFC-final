import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), getRep: vi.fn() }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc, from: m.from }) }));
vi.mock('@/lib/db/server', () => ({ getRep: m.getRep }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => true }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/lib/env', () => ({ env: { TIMINGS_ENABLED: false } }));

import { POST } from '@/app/api/sessions/route';
import { GET as readSession, PATCH } from '@/app/api/sessions/[id]/route';
import { GET } from '@/app/api/sessions/offline-account/route';
import { OFFLINE_OWNER_HEADER, OFFLINE_RETRY_MS } from '@/lib/offline/contract';

const id = '11111111-1111-4111-8111-111111111111';
const token = '22222222-2222-4222-8222-222222222222';
const request = (method: string, body: unknown, owner = 'rep') =>
  new Request('http://localhost/api/sessions', {
    method,
    headers: { [OFFLINE_OWNER_HEADER]: owner },
    body: JSON.stringify(body),
  });
const context = { params: Promise.resolve({ id }) };
const offline = { expected_revision: 0, save_id: token };

beforeEach(() => {
  vi.resetAllMocks();
  m.getRep.mockResolvedValue({ userId: 'rep' });
  m.rpc.mockResolvedValue({ data: id, error: null });
});

it('takes owner from the server and serves it without caching', async () => {
  const response = await GET(new Request('http://localhost/api/sessions/offline-account'));
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ owner: 'rep' });
});

it('rejects an account switch before either write', async () => {
  expect((await POST(request('POST', { session_id: id }, 'other'))).status).toBe(401);
  expect((await PATCH(request('PATCH', { offline }, 'other'), context)).status).toBe(401);
  expect(m.rpc).not.toHaveBeenCalled();
});

it('only reads current details for the signed-in owner and disables caching', async () => {
  const current = { details_revision: 3, prospect_company: 'Saved Example' };
  const query = {
    select: () => query,
    eq: vi.fn(() => query),
    is: vi.fn(() => query),
    maybeSingle: async () => ({ data: current, error: null }),
  };
  m.from.mockReturnValue(query);
  const get = (owner: string) =>
    readSession(
      new Request('http://localhost/api/sessions/' + id, {
        headers: { [OFFLINE_OWNER_HEADER]: owner },
      }),
      context,
    );
  expect((await get('other')).status).toBe(401);
  expect(m.from).not.toHaveBeenCalled();
  const response = await get('rep');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ current });
  expect(query.eq).toHaveBeenCalledWith('id', id);
  expect(query.eq).toHaveBeenCalledWith('user_id', 'rep');
  expect(query.eq).toHaveBeenCalledWith('status', 'active');
  expect(query.is).toHaveBeenCalledWith('erasure_requested_at', null);
  expect(m.rpc).not.toHaveBeenCalled();
});

it('maps a server rejection of an expired capture date', async () => {
  const captured_at = new Date(Date.now() - OFFLINE_RETRY_MS - 1_000).toISOString();
  m.rpc.mockResolvedValue({
    data: null,
    error: { code: 'P5A04', message: 'invalid_captured_at' },
  });
  expect((await POST(request('POST', { session_id: id, captured_at }))).status).toBe(422);
  expect(m.rpc).toHaveBeenCalledWith(
    'create_rep_lead',
    expect.objectContaining({ p_captured_at: captured_at }),
  );
});

it('passes the accepted capture time and the expected revision to Postgres', async () => {
  const captured_at = new Date(Date.now() - 86_400_000).toISOString();
  expect((await POST(request('POST', { session_id: id, captured_at }))).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledWith('create_rep_lead', {
    p_session_id: id,
    p_rep_id: 'rep',
    p_captured_at: captured_at,
  });
  m.rpc.mockResolvedValue({ data: { id, details_revision: 1 }, error: null });
  const saved = await PATCH(request('PATCH', { offline, prospect_name: 'Person' }), context);
  expect(await saved.json()).toEqual({ revision: 1 });
  expect(m.rpc).toHaveBeenCalledWith(
    'save_session_details',
    expect.objectContaining({
      p_expected_revision: 0,
      p_offline_save_id: token,
      p_user_id: 'rep',
    }),
  );
});

it.each([
  ['P5A01', 410, 'lead_deleted'],
  ['P5A02', 409, 'lead_conflict'],
])('maps the create rejection %s to a public code', async (code, status, error) => {
  m.rpc.mockResolvedValue({ data: null, error: { code, message: 'internal detail' } });
  const response = await POST(request('POST', { session_id: id }));
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
});

it('maps a removed lead on save to a public code', async () => {
  m.rpc.mockResolvedValue({ data: null, error: { code: 'P5A01', message: 'internal detail' } });
  const response = await PATCH(request('PATCH', { offline }), context);
  expect(response.status).toBe(410);
  expect(await response.json()).toEqual({ error: 'lead_deleted' });
});

it.each([
  ['rep', 410, 'lead_deleted'],
  ['other', 404, 'session_not_found'],
] as const)(
  'returns the scoped marker response for %s after the write misses',
  async (markerOwner, status, error) => {
    m.rpc.mockResolvedValue({ data: null, error: { code: 'P0002', message: 'session_not_found' } });
    const filters = new Map();
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        filters.set(key, value);
        return query;
      },
      maybeSingle: async () => ({
        data:
          filters.get('session_id') === id &&
          (!filters.has('user_id') || filters.get('user_id') === markerOwner)
            ? { session_id: id }
            : null,
        error: null,
      }),
    };
    m.from.mockReturnValue(query);
    const result = await PATCH(request('PATCH', { offline, prospect_name: 'Person' }), context);
    expect(result.status).toBe(status);
    expect(await result.json()).toEqual({ error });
  },
);

it.each(['edit', 'offline'] as const)(
  'returns the rep’s current fields on a stale %s save',
  async (kind) => {
    const current = { details_revision: 2, prospect_name: 'Newer' };
    const query = {
      select: () => query,
      eq: vi.fn(() => query),
      is: () => query,
      maybeSingle: async () => ({ data: current, error: null }),
    };
    m.from.mockReturnValue(query);
    m.rpc.mockImplementation(async (_name, args) =>
      args.p_expected_revision === 1
        ? { data: null, error: { code: 'P5A03' } }
        : { data: { id }, error: null },
    );
    const response = await PATCH(
      new Request('http://localhost/api/sessions/' + id, {
        method: 'PATCH',
        headers: kind === 'offline' ? { [OFFLINE_OWNER_HEADER]: 'rep' } : {},
        body: JSON.stringify({
          [kind]: { ...offline, expected_revision: 1 },
          custom_problems: 'Topic',
        }),
      }),
      context,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'lead_changed', current });
    expect(query.eq).toHaveBeenCalledWith('user_id', 'rep');
    expect(m.rpc).toHaveBeenCalledWith(
      'save_session_details',
      expect.objectContaining({
        p_expected_revision: 1,
        p_offline_save_id: token,
      }),
    );
  },
);
