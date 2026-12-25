import { reportAiProviderFailure } from '@/lib/ai/provider-alert';
import { afterEach, expect, it, vi } from 'vitest';

const { env } = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock('@/lib/env', () => ({ env }));
vi.mock('@/lib/ai/provider-alert', () => ({ reportAiProviderFailure: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  [429, 'test/fallback'],
  [503, 'test/fallback'],
  [400, null],
  [401, null],
  [402, null],
  [403, null],
])('handles HTTP %i with the configured decision model and v1 endpoint', async (status, retry) => {
  vi.resetModules();
  Object.assign(env, {
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'test',
    JEV_ENABLED: true,
    JEV_MODEL: 'test/legacy',
    DECISION_ENABLED: true,
    DECISION_MODEL: 'test/primary',
    DECISION_MODEL_FALLBACK: 'test/fallback',
    DECISION_API: 'v1',
    MODEL_DECISION_THINKING: 'off',
  });
  const requests: unknown[] = [];
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    requests.push([url.href, JSON.parse(init.body as string)]);
    if (requests.length === 1) return new Response(null, { status });
    expect(warn).toHaveBeenCalledOnce();
    expect(reportAiProviderFailure).toHaveBeenCalledOnce();
    return Response.json({ answers: { answer: { noul: 0.8 } } });
  });
  const { decisionClient } = await import('@/lib/decisions/server');
  expect(
    await decisionClient()?.yes({ state: 'Test stock is available', question: 'Available?' }),
  ).toBe(retry ? 0.8 : null);
  if (status !== 400) {
    expect(reportAiProviderFailure).toHaveBeenCalledOnce();
    expect(reportAiProviderFailure).toHaveBeenCalledWith(
      expect.objectContaining({ status }),
      'test/primary:thinking=off',
      'openrouter',
    );
    expect(warn).toHaveBeenCalledOnce();
  }
  expect(requests).toEqual(
    ['test/primary', ...(retry ? [retry] : [])].map((model) => [
      'https://openrouter.ai/api/v1/decisions',
      expect.objectContaining({
        model,
        provider: { zdr: true, data_collection: 'deny' },
        reasoning: { effort: 'none' },
      }),
    ]),
  );
});

it.each([undefined, 'mock'])('keeps legacy retry behavior with fallback %s', async (fallback) => {
  vi.resetModules();
  Object.assign(env, {
    DECISION_ENABLED: undefined,
    DECISION_MODEL: undefined,
    DECISION_MODEL_FALLBACK: fallback,
    DECISION_API: undefined,
    MODEL_DECISION_THINKING: 'default',
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'test',
    JEV_MODEL: 'test/legacy',
    JEV_ENABLED: true,
  });
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    requests.push([url.pathname, body.model, Object.hasOwn(body, 'reasoning')]);
    if (requests.length === 1) throw new DOMException('Test timeout', 'TimeoutError');
    return Response.json({ answers: { answer: { noul: 0.8 } } });
  });
  const { decisionClient } = await import('@/lib/decisions/server');
  expect(await decisionClient()?.yes({ state: 'Test', question: 'Available?' })).toBe(0.8);
  expect(requests).toEqual([
    ['/api/alpha/decisions', 'test/legacy', false],
    ['/api/alpha/decisions', 'test/legacy', false],
  ]);
  expect(reportAiProviderFailure).not.toHaveBeenCalled();
});

it('lets an explicit disable override the legacy enable setting', async () => {
  vi.resetModules();
  Object.assign(env, {
    DECISION_ENABLED: false,
    DECISION_MODEL: 'test/primary',
    JEV_ENABLED: true,
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'test',
  });
  const { decisionClient } = await import('@/lib/decisions/server');
  expect(decisionClient()).toBeNull();
});

it('returns no decision client for a mock primary', async () => {
  vi.resetModules();
  Object.assign(env, {
    DECISION_ENABLED: true,
    DECISION_MODEL: 'mock',
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'test',
  });
  const { decisionClient } = await import('@/lib/decisions/server');
  expect(decisionClient()).toBeNull();
});
