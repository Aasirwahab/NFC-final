import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { serverEnvSchema } from '@/lib/env.schema';
import { encryptTokens, decryptTokens, stateCookie } from '@/lib/crm/crypto';
import { callCrmApi, retryAfterSeconds } from '@/lib/http/crm-api';
import { hubspot } from '@/lib/crm/providers';

const config = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example' } as Record<string, unknown>,
  getRep: vi.fn(),
  from: vi.fn(),
  upsert: vi.fn(),
  rpc: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@/lib/env', () => ({ env: config.env }));
vi.mock('@/lib/db/server', () => ({ getRep: config.getRep }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({ from: config.from, rpc: config.rpc }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ set: config.set, get: config.get, delete: config.remove }),
}));

import { GET as connect } from '@/app/api/crm/hubspot/connect/route';
import { GET as callback } from '@/app/api/crm/hubspot/callback/route';
import { crmSummary } from '@/lib/crm/store';

const secret = 'a-made-up-key-for-crm-tests-0123456789';
const rep = '22222222-2222-4222-8222-222222222222';
const differentRep = '11111111-1111-4111-8111-111111111111';
const start = new Request('https://app.example/api/crm/hubspot/connect');
const basics = {
  SUPABASE_URL: 'https://db.example',
  NEXT_PUBLIC_SUPABASE_URL: 'https://db.example',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  NEXT_PUBLIC_APP_URL: 'https://app.example',
  WORKER_SECRET: 'a'.repeat(32),
  CRON_SECRET: 'b'.repeat(32),
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(config.env, {
    CRM_ENABLED: true,
    CRM_SECRET_KEY: secret,
    CRM_FAKE: true,
    HUBSPOT_CLIENT_ID: 'sample',
    HUBSPOT_CLIENT_SECRET: 'sample',
  });
  config.getRep.mockResolvedValue({ userId: rep, confirmedEmail: 'rep@example.com' });
  config.from.mockReturnValue({ upsert: config.upsert });
  config.upsert.mockResolvedValue({ error: null });
  config.rpc.mockResolvedValue({ data: true, error: null });
});

describe('HubSpot OAuth routes', () => {
  it('does nothing with the switch off or without client keys', async () => {
    config.env.CRM_ENABLED = false;
    expect((await connect(start)).status).toBe(404);
    expect((await callback(start)).status).toBe(404);
    expect(await crmSummary(rep)).toBeNull();
    config.env.CRM_ENABLED = true;
    config.env.HUBSPOT_CLIENT_SECRET = undefined;
    expect((await connect(start)).status).toBe(404);
    expect(config.getRep).not.toHaveBeenCalled();
    expect(config.from).not.toHaveBeenCalled();
    expect(config.rpc).not.toHaveBeenCalled();
  });

  it('rejects the wrong rep, consumes state before writing, and rejects replay', async () => {
    const first = await connect(start);
    expect(first.status).toBe(303);
    const jar = config.set.mock.calls[0]?.[0];
    expect(jar).toMatchObject({
      ...stateCookie,
      sameSite: 'lax',
      httpOnly: true,
      secure: true,
      maxAge: 600,
    });
    const request = new Request(first.headers.get('location')!);
    config.get.mockReturnValue({ value: jar.value });
    config.getRep.mockResolvedValueOnce({
      userId: differentRep,
      confirmedEmail: 'other@example.com',
    });
    expect((await callback(request)).headers.get('location')).toContain('hubspot=failed');
    expect(config.rpc).not.toHaveBeenCalled();
    expect((await callback(request)).headers.get('location')).toContain('hubspot=connected');
    expect(config.rpc.mock.calls.map(([name]) => name)).toEqual([
      'crm_consume_state',
      'crm_connect',
    ]);
    const { p_cipher: cipher } = config.rpc.mock.calls[1]?.[1];
    expect(decryptTokens(secret, rep, '100', cipher)?.access).toMatch(/^access-/);
    expect(decryptTokens(secret, differentRep, '100', cipher)).toBeNull();
    expect(decryptTokens(secret, rep, '101', cipher)).toBeNull();
    config.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect((await callback(request)).headers.get('location')).toContain('hubspot=failed');
    expect(config.rpc.mock.calls.map(([name]) => name)).toEqual([
      'crm_consume_state',
      'crm_connect',
      'crm_consume_state',
    ]);
  });

  it('blocks a cross-site connect and sends the real authorize route to HubSpot', async () => {
    const external = new Request(start, { headers: { 'sec-fetch-site': 'cross-site' } });
    expect((await connect(external)).status).toBe(403);
    expect(config.upsert).not.toHaveBeenCalled();
    config.env.CRM_FAKE = false;
    const destination = new URL((await connect(start)).headers.get('location')!);
    expect(destination.origin + destination.pathname).toBe(
      'https://app.hubspot.com/oauth/authorize',
    );
    expect(destination.searchParams.get('scope')?.split(' ')).toEqual([
      'oauth',
      'crm.objects.contacts.read',
      'crm.objects.contacts.write',
    ]);
    expect(destination.searchParams.has('client_secret')).toBe(false);
  });
});

it('defaults to off, requires a long key when enabled and refuses fake on Vercel', () => {
  const initial = serverEnvSchema.safeParse(basics);
  expect(initial.success && initial.data.CRM_ENABLED).toBe(false);
  const withoutKey = serverEnvSchema.safeParse({ ...basics, CRM_ENABLED: 'true' });
  expect(withoutKey.success).toBe(false);
  if (!withoutKey.success)
    expect(withoutKey.error.issues.some((issue) => issue.path[0] === 'CRM_SECRET_KEY')).toBe(true);
  const fake = serverEnvSchema.safeParse({ ...basics, CRM_FAKE: 'true', VERCEL: '1' });
  expect(fake.success).toBe(false);
  if (!fake.success)
    expect(fake.error.issues.some((issue) => issue.path[0] === 'CRM_FAKE')).toBe(true);
});

it('binds ciphertext to the rep and account and refuses unapproved HTTP origins', async () => {
  const cipher = encryptTokens(secret, rep, {
    account: '1',
    access: 'clear-access',
    refresh: 'clear-refresh',
    expiresAt: 10,
  });
  expect(cipher).not.toMatch(/clear-/);
  expect(decryptTokens(secret, rep, '1', cipher + 'broken')).toBeNull();
  await expect(
    callCrmApi({
      url: 'https://api.hubspot.com.other.example/contacts',
      method: 'GET',
      headers: {},
    }),
  ).rejects.toThrow(/^refused$/);
  expect(retryAfterSeconds('Wed, 01 Jan 2020 00:02:00 GMT', Date.UTC(2020, 0, 1))).toBe(120);
});

it('batch reads unique note associations', async () => {
  const http = vi
    .fn()
    .mockResolvedValueOnce({
      status: 200,
      json: { results: [{ toObjectId: 42 }, { id: '42' }] },
    })
    .mockResolvedValueOnce({
      status: 200,
      json: { results: [{ id: '42', properties: { hs_note_body: 'Different reference' } }] },
    });
  const records = hubspot(http, { id: 'fake', secret: 'fake' }).records('fake', async () => {});
  await expect(records.findNote('7', 'wanted')).resolves.toBeNull();
  expect(JSON.parse(http.mock.calls[1]![0].body).inputs).toEqual([{ id: '42' }]);
});

it('caps Retry-After at one day', () => {
  expect(retryAfterSeconds('999999')).toBe(86_400);
  expect(retryAfterSeconds('Fri, 03 Jan 2020 00:00:00 GMT', Date.UTC(2020, 0, 1))).toBe(86_400);
});

it('keeps connected HubSpot fields in the saved lead’s existing More fold', () => {
  const path = 'app/(app)/sessions/[id]/edit/';
  const page = readFileSync(path + 'page.tsx', 'utf8');
  const form = readFileSync(path + 'details-form.tsx', 'utf8');
  expect(page).toMatch(
    /hubspotDetails=\{\s*saved\s*&&\s*crm\?\.connection\?\.status === 'connected'\s*&&\s*crmLead/,
  );
  expect(page).not.toContain('<summary>Details for HubSpot</summary>');
  expect(form).toMatch(
    /!capturing[\s\S]*?<details id="more"[\s\S]*?\{hubspotDetails\}[\s\S]*?<\/details>/,
  );
  expect(form.match(/\{hubspotDetails\}/g)).toHaveLength(1);
});
