import type { DecisionClient } from '@/lib/decisions/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: {
    PEOPLE_SEARCH_ENABLED: true,
    EXA_API_KEY: 'fictional-people-key' as string | undefined,
    SEARCH_PROVIDER: 'serper' as string | undefined,
    SEARCH_API_KEY: 'fictional-serper-key',
    SEARCH_FALLBACK_PROVIDER: 'brave' as string | undefined,
    SEARCH_FALLBACK_API_KEY: 'fictional-brave-key',
    SEARCH_FALLBACK2_PROVIDER: 'exa' as string | undefined,
    SEARCH_FALLBACK2_API_KEY: 'fictional-exa-key',
    TIMINGS_ENABLED: true,
  },
  decision: null as DecisionClient | null,
  alert: vi.fn(),
  budget: vi.fn(async () => null),
}));

vi.mock('@/lib/env', () => ({ env: mocks.env }));
vi.mock('@/lib/alert', () => ({ alert: mocks.alert }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'fictional-rep' }) }));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: mocks.budget }));
vi.mock('@/lib/decisions/server', () => ({ decisionClient: () => mocks.decision }));

const defaults = { ...mocks.env };
const fetchMock = vi.fn<typeof fetch>();
const profile = {
  url: 'https://www.linkedin.com/in/fictional-mira-fenlock',
  title: 'Mira Fenlock - Director - Ember Kite',
};
const body = { name: 'Mira Fenlock', company: 'Ember Kite', title: 'Director', place: 'Fableton' };
const payload = (init?: RequestInit) =>
  JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;

const judge: DecisionClient = {
  pick: async () =>
    ({ choice: 'same_company', confidence: 0.99, probabilities: { same_company: 0.99 } }) as never,
  yes: async () => null,
};

async function call(requestBody: unknown = body) {
  const { POST } = await import('@/app/api/lookup/linkedin/route');
  return POST(
    new Request('http://localhost/api/lookup/linkedin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(requestBody),
    }),
  );
}

beforeEach(() => {
  vi.resetModules();
  mocks.decision = null;
  vi.clearAllMocks();
  Object.assign(mocks.env, defaults);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('sends supported Exa people options and natural language, reusing an Exa key', async () => {
  mocks.env.EXA_API_KEY = undefined;
  fetchMock.mockImplementation(async (_url, init) =>
    payload(init).category === 'people'
      ? Response.json({
          results: [
            { ...profile, highlights: ['<b>Director</b> at Ember Kite.'] },
            { ...profile, url: profile.url.replace('https:', 'http:') + '-other' },
            { ...profile, url: 'https://fictional.example/in/mira' },
          ],
        })
      : Response.json({ organic: [{ ...profile, link: profile.url }] }),
  );
  const response = await call();
  expect(response.status).toBe(200);
  expect((await response.json()).candidates).toEqual([
    expect.objectContaining({ url: profile.url, snippet: 'Director at Ember Kite.' }),
  ]);
  const people = fetchMock.mock.calls.find(([, init]) => payload(init).category === 'people');
  expect(String(people?.[0])).toBe('https://api.exa.ai/search');
  expect(people?.[1]?.headers).toMatchObject({ 'x-api-key': 'fictional-exa-key' });
  expect(payload(people?.[1])).toEqual({
    category: 'people',
    numResults: 10,
    contents: { highlights: { maxCharacters: 400 } },
    includeDomains: ['linkedin.com/in'],
    query: expect.stringMatching(/^Find .*Mira Fenlock.*Ember Kite.*Director.*Fableton/),
  });
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"providerCalls":3'));
  expect(vi.mocked(console.log).mock.calls.flat().join()).not.toMatch(/Mira|Ember Kite|Fableton/);
  await call();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('"providerCalls":0'));
});

it('caps actual outbound attempts including fallbacks at eight and debits one lookup', async () => {
  mocks.decision = judge;
  fetchMock.mockImplementation(async () =>
    Response.json(
      fetchMock.mock.calls.length === 8
        ? {
            organic: [{ ...profile, link: profile.url }],
            web: { results: [profile] },
            results: [profile],
          }
        : { organic: [], web: { results: [] }, results: [] },
    ),
  );
  const response = await call();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    candidates: [expect.objectContaining({ url: profile.url, label: 'exact_match' })],
    likelyUrl: null,
  });
  expect(fetchMock).toHaveBeenCalledTimes(8);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"providerCalls":8'));
  expect(mocks.budget).toHaveBeenCalledExactlyOnceWith('fictional-rep', 'lookups');
});

it('cancels an in-flight provider request and starts no fallback for it', async () => {
  vi.useFakeTimers();
  mocks.decision = judge;
  const cancelled = vi.fn();
  fetchMock.mockImplementation(async (url, init) => {
    if (String(url) === 'https://api.exa.ai/search') return Response.json({ results: [] });
    if (payload(init).q?.startsWith('site:')) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          cancelled();
          reject(init.signal?.reason);
        });
      });
    }
    return Response.json({ organic: [{ ...profile, link: profile.url }] });
  });
  const lookup = call();
  // Let the module load and the three first-wave requests start before advancing the deadline.
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  await vi.advanceTimersByTimeAsync(3_000);
  const response = await lookup;
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    candidates: [expect.objectContaining({ url: profile.url, label: 'exact_match' })],
    likelyUrl: null,
  });
  expect(mocks.alert).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(cancelled).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('recommends the same perfect match when all searches and judging complete', async () => {
  mocks.decision = judge;
  fetchMock.mockImplementation(async (_url, init) =>
    payload(init).category === 'people'
      ? Response.json({ results: [profile] })
      : Response.json({ organic: [{ ...profile, link: profile.url }] }),
  );
  const response = await call();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ likelyUrl: profile.url });
});

it('reports an Exa people outage through provider alerts and still returns ordinary results', async () => {
  fetchMock.mockImplementation(async (_url, init) =>
    payload(init).category === 'people'
      ? new Response(null, { status: 429 })
      : Response.json({ organic: [{ ...profile, link: profile.url }] }),
  );
  const response = await call();
  expect(response.status).toBe(200);
  expect((await response.json()).candidates).toHaveLength(1);
  expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(
    'search_unavailable',
    expect.objectContaining({ provider: 'exa_people', status: 429, reason: 'http_429' }),
  );
});

it('uses the dedicated Exa key when ordinary web search is unconfigured', async () => {
  mocks.env.SEARCH_PROVIDER = undefined;
  mocks.env.SEARCH_FALLBACK_PROVIDER = undefined;
  mocks.env.SEARCH_FALLBACK2_PROVIDER = undefined;
  fetchMock.mockResolvedValue(Response.json({ results: [profile] }));
  const response = await call({ ...body, title: null, place: null });
  expect(payload(fetchMock.mock.calls[0]?.[1]).query).toBe(
    'Find the LinkedIn profile for Mira Fenlock at Ember Kite.',
  );
  expect(response.status).toBe(200);
  expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
    'x-api-key': 'fictional-people-key',
  });
});

it('keeps people search and provider counts out of the legacy path', async () => {
  mocks.env.PEOPLE_SEARCH_ENABLED = false;
  fetchMock.mockImplementation(async () =>
    Response.json({
      organic: [{ ...profile, link: profile.url }],
    }),
  );
  const response = await call();
  expect(response.status).toBe(200);
  expect(fetchMock.mock.calls.map(([, init]) => payload(init))).toEqual([
    { q: '"Mira Fenlock" "Ember Kite" LinkedIn', num: 10 },
    { q: 'site:linkedin.com/in "Mira Fenlock" "Ember Kite"', num: 10 },
  ]);
  expect(vi.mocked(console.log).mock.calls.flat().join()).not.toContain('providerCalls');
});
