import { describe, expect, it, vi } from 'vitest';
import { mockPitchModel, mockResearchModel } from '@/lib/ai/mock';
import { createEnrichHandler, type EnrichDeps } from '@/lib/enrich/pipeline';
import type { JobContext } from '@/lib/jobs/types';
import { serverEnvSchema } from '@/lib/env.schema';

const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const candidates = Array.from({ length: 4 }, (_, i) => ({
  domain: `example${i}.com`,
  url: `https://example${i}.com/`,
  title: 'Example',
  snippet: 'Business',
  score: null,
}));

function setup(search?: EnrichDeps['websiteSearch'], website: string | null = null) {
  const cache = new Map<string, unknown>();
  const set = vi.fn(async (key: string, value: unknown, ttl: number) => {
    void ttl;
    cache.set(key, value);
  });
  const store = vi.fn(async (input: Parameters<EnrichDeps['commit']>[0]) => {
    void input;
    return 'committed' as const;
  });
  const reject = vi.fn(async (input: Parameters<EnrichDeps['reject']>[0]) => {
    void input;
    return 'rejected' as const;
  });
  const fetchPage = vi.fn(async (url: string) => ({ ok: false, body: '', url }));
  const deps: EnrichDeps = {
    loadSnapshot: async () => ({
      session: {
        id: sessionId,
        user_id: userId,
        status: 'active',
        details_revision: 1,
        prospect_name: 'Pat Smith',
        prospect_company: 'Acme Bakery',
        prospect_email: null,
        prospect_website: website,
        niche: null,
        problems: ['admin'],
        custom_problems: null,
        memorable_info: null,
      },
      rep: null,
      business: null,
      knowledge: [],
      event: null,
    }),
    commit: store,
    reject,
    fetchPage,
    cache: {
      get: async <T>(key: string) => (cache.get(key) as T | undefined) ?? null,
      set,
      incr: async () => 1,
    },
    semaphore: { tryAcquire: async () => async () => {} },
    researchModel: { id: 'mock', model: mockResearchModel() },
    pitchModel: { id: 'mock', model: mockPitchModel() },
    websiteSearch: search,
    log: () => {},
  };
  const ctx = {
    job: { id: 'job', session_id: sessionId, payload: null },
    step: async (_name: string, _ms: number, fn: () => Promise<unknown>) => fn(),
    defer: () => {
      throw new Error('deferred');
    },
  } as unknown as JobContext;
  return { deps, ctx, store, reject, fetchPage, set };
}

describe('web research suggestions', () => {
  it('stores at most three suggestions without fetching or using their sites', async () => {
    const t = setup(async () => candidates);
    await createEnrichHandler(t.deps)(t.ctx);
    const result = (t.store.mock.calls[0] ?? t.reject.mock.calls[0])![0] as {
      research: { websiteCandidates: unknown[]; domain: string | null; facts: unknown[] };
    };
    expect(result.research.websiteCandidates).toHaveLength(3);
    expect(result.research.domain).toBeNull();
    expect(result.research.facts).toEqual([]);
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it('caches a miss for one hour', async () => {
    const t = setup(async () => []);
    await createEnrichHandler(t.deps)(t.ctx);
    expect(t.set).toHaveBeenCalledWith('website-suggestions:acme-bakery', [], 3600);
  });

  it('continues to write a pitch when the search fails', async () => {
    const t = setup(async () => {
      throw new Error('search unavailable');
    });
    await createEnrichHandler(t.deps)(t.ctx);
    expect(t.store.mock.calls.length + t.reject.mock.calls.length).toBe(1);
  });

  it('defaults the switch off', () => {
    const shape = serverEnvSchema.shape.RESEARCH_WEB_SEARCH_ENABLED;
    expect(shape.parse(undefined)).toBe(false);
    expect(shape.parse('true')).toBe(true);
  });

  it('leaves the legacy research output unchanged when search is off', async () => {
    const t = setup();
    await createEnrichHandler(t.deps)(t.ctx);
    const result = (t.store.mock.calls[0] ?? t.reject.mock.calls[0])![0];
    expect(result.research).toEqual({
      domain: null,
      domainSource: null,
      pages: [],
      summary: null,
      facts: [],
      model: null,
    });
    expect(t.fetchPage).toHaveBeenCalled();
    expect(t.set).toHaveBeenCalledWith('resolve:acme-bakery', { domain: null }, 86400);
  });
});

it('uses separate research cache entries for each thinking setting', async () => {
  const t = setup(undefined, 'https://example.com/');
  t.fetchPage.mockImplementation(async (url) => ({
    url,
    ok: true,
    body: '<html><body><p>' + 'Sample business information. '.repeat(25) + '</p></body></html>',
  }));
  const model = mockResearchModel();
  t.deps.pitchModel.version = 'mock:thinking=off';
  const run = createEnrichHandler(t.deps);
  for (const thinking of ['default', 'low', 'high', 'low'] as const) {
    t.deps.researchModel = {
      id: 'test/research',
      model,
      thinking,
      version: thinking === 'default' ? 'test/research' : `test/research:thinking=${thinking}`,
    };
    await run(t.ctx);
  }
  expect(model.doGenerateCalls).toHaveLength(3);
  expect(t.set.mock.calls.map(([key]) => key)).toContain('research:example.com:test/research');
  expect(t.store.mock.calls.map(([result]) => result.research?.model)).toEqual([
    'test/research',
    'test/research:thinking=low',
    'test/research:thinking=high',
    'test/research:thinking=low',
  ]);
  expect(t.store.mock.calls[0]?.[0].model).toBe('mock:thinking=off');
});
