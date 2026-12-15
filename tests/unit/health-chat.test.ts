import { beforeEach, expect, it, vi } from 'vitest';

const envState = vi.hoisted(() => ({
  CHAT_ENABLED: true,
  MODEL_CHAT: 'mock',
  MODEL_PITCH: 'some/model',
  MODEL_RESEARCH: undefined as string | undefined,
  SEARCH_PROVIDER: undefined as string | undefined,
}));
vi.mock('@/lib/env', () => ({ env: envState }));
vi.mock('@/lib/security/once', () => ({
  claimOnce: vi.fn(),
  pingRedis: vi.fn(async () => ({ status: 'ok' })),
}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));
vi.mock('@/lib/jobs/handlers', () => ({ handlers: { enrich: () => {} } }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'in', 'order', 'or']) chain[k] = () => chain;
      chain.gte = async () => ({ count: 0, data: [], error: null });
      chain.limit = async () => ({ data: [], error: null });
      return chain;
    },
  }),
}));

import { GET } from '@/app/api/health/route';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(Date.now() + 60_000));
});

it('reports chat degraded (still 200) when chat is on with the mock model', async () => {
  envState.CHAT_ENABLED = true;
  envState.MODEL_CHAT = 'mock';
  const res = await GET();
  expect(res.status).toBe(200);
  expect((await res.json()).checks.chat).toBe('degraded');
});

it('reports chat ok with a real model, or with chat switched off', async () => {
  envState.MODEL_CHAT = 'some/model';
  expect((await (await GET()).json()).checks.chat).toBe('ok');
  vi.setSystemTime(new Date(Date.now() + 60_000));
  envState.CHAT_ENABLED = false;
  envState.MODEL_CHAT = 'mock';
  expect((await (await GET()).json()).checks.chat).toBe('ok');
});

it('reports models degraded (still 200) whenever the pitch or chat model is the mock', async () => {
  vi.setSystemTime(new Date(Date.now() + 120_000));
  envState.MODEL_CHAT = 'some/model';
  envState.MODEL_PITCH = 'mock';
  let res = await GET();
  expect(res.status).toBe(200);
  let body = await res.json();
  expect(body.status).toBe('ok');
  expect(body.checks.models).toBe('degraded');
  expect(body.reasons).toContain('mock in use: MODEL_PITCH');
  vi.setSystemTime(new Date(Date.now() + 60_000));
  envState.MODEL_PITCH = 'some/model';
  envState.MODEL_RESEARCH = 'mock';
  envState.SEARCH_PROVIDER = 'mock';
  body = await (await GET()).json();
  expect(body.checks.models).toBe('degraded');
  expect(body.reasons).toContain('mock in use: MODEL_RESEARCH, SEARCH_PROVIDER');
  vi.setSystemTime(new Date(Date.now() + 60_000));
  envState.MODEL_RESEARCH = undefined;
  envState.SEARCH_PROVIDER = 'brave';
  res = await GET();
  body = await res.json();
  expect(body.checks.models).toBe('ok');
});
