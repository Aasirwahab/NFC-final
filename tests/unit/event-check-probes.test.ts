import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ api: vi.fn(), scan: vi.fn() }));
vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: m.api }));
vi.mock('@/lib/capture/card', () => ({ readCard: m.scan }));
vi.mock('@/lib/ai/models', () => ({ visionModel: () => ({ model: 'fictional-model' }) }));
vi.mock('@/lib/ai/registry', () => ({
  modelSettings: () => ({ id: 'fictional-model', thinking: 'off' }),
  openRouterReasoning: () => undefined,
}));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    SEARCH_PROVIDER: 'serper',
    SEARCH_API_KEY: 'fictional-serper-key',
    SEARCH_FALLBACK_PROVIDER: 'serpapi',
    SEARCH_FALLBACK_API_KEY: 'fictional-serpapi-key',
    SEARCH_FALLBACK2_PROVIDER: 'serper',
    SEARCH_FALLBACK2_API_KEY: 'fictional-serper-key',
    PEOPLE_SEARCH_ENABLED: true,
    EXA_API_KEY: 'fictional-exa-key',
    DECISION_ENABLED: true,
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'fictional-model-key',
  },
}));

import { checkEvent } from '@/app/(ops)/ops/event-check';

it('makes one direct call per provider and checks a single decision and a bundled JPEG', async () => {
  vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
  m.api.mockImplementation(async ({ url }: { url: string }) => {
    if (url.includes('serper.dev')) throw Object.assign(new Error(), { status: 401 });
    if (url.includes('serpapi.com')) return { organic_results: [] };
    if (url.includes('exa.ai')) return { results: [] };
    throw Object.assign(new Error(), { status: 500 });
  });
  m.scan.mockResolvedValue({ name: 'Mira Starling' });
  const results = await checkEvent();
  expect(results).toMatchObject([
    { label: 'serper', ok: false, reason: 'Key rejected' },
    { label: 'serpapi', ok: true, reason: 'Answered' },
    { label: 'exa_people', ok: true, reason: 'Answered' },
    { label: 'Decision', ok: false, reason: 'No valid decision' },
    { label: 'Card scan', ok: true, reason: 'Answered' },
  ]);
  expect(m.api).toHaveBeenCalledTimes(4);
  expect(m.scan).toHaveBeenCalledOnce();
  const jpeg: Uint8Array = m.scan.mock.calls[0]?.[0].jpeg;
  expect([...jpeg.slice(0, 3)]).toEqual([255, 216, 255]);
  expect(jpeg.length).toBeLessThan(20_000);
  expect(results.every(({ ms }) => ms >= 0)).toBe(true);
});

it('explicitly traces the fictional card into the ops server bundle', async () => {
  const { default: config } = await import('../../next.config');
  expect(config.outputFileTracingIncludes?.['/ops']).toContain(
    './app/[(]ops[)]/ops/event-check-card.jpg',
  );
});
