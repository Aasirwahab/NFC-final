import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  call: vi.fn(),
  read: vi.fn(),
  readMany: vi.fn(),
  record: vi.fn(),
  alert: vi.fn(),
}));
vi.mock('@/lib/http/fixed-api', () => ({ callFixedApi: state.call }));
vi.mock('@/lib/alert', () => ({ alert: state.alert }));
vi.mock('@/lib/search/state', () => ({
  readProviderState: state.read,
  readProviderStates: state.readMany,
  recordProviderOutcome: state.record,
  markRealSearch: async () => {},
}));

import { findCompanySite } from '@/lib/lookup/company';
import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import { lookupMessage, profileSearchHint } from '@/lib/lookup/picker-state';
import {
  braveSearch,
  exaSearch,
  exaPeopleSearch,
  resetSearchAlerts,
  serpApiSearch,
  serperSearch,
  withFallback,
} from '@/lib/search/providers';
import { SearchUnavailableError } from '@/lib/search/types';

const person = { name: 'Mira Starling', company: 'Orbit Teacups' };
const profile = {
  url: 'https://www.linkedin.com/in/mira-starling-fiction',
  title: 'Mira Starling - Director - Orbit Teacups',
};
const cases = [401, 402, 403, 429, 500, 'timeout', 'empty', 'results'] as const;
type Outcome = (typeof cases)[number];
function reply(outcome: Outcome) {
  if (typeof outcome === 'number') throw Object.assign(new Error(), { status: outcome });
  if (outcome === 'timeout') throw Object.assign(new Error(), { reason: 'timeout' });
  if (outcome === 'empty') return { organic: [], organic_results: [], results: [] };
  return {
    organic: [{ ...profile, link: profile.url }],
    organic_results: [{ ...profile, link: profile.url }],
    results: [profile],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSearchAlerts();
  state.read.mockResolvedValue(null);
  state.readMany.mockImplementation(async (providers: string[]) =>
    Promise.all(providers.map((p) => state.read(p))),
  );
  state.record.mockResolvedValue(1);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('lookup truth', () => {
  it('checks all 512 two-provider and people outcomes', async () => {
    for (const first of cases) {
      for (const second of cases) {
        for (const people of cases) {
          state.call.mockImplementation(async ({ url }: { url: string }) =>
            reply(
              url.includes('serper.dev') ? first : url.includes('serpapi.com') ? second : people,
            ),
          );
          const result = await findLinkedInProfile({
            ...person,
            search: withFallback(serperSearch('fake'), serpApiSearch('fake')),
            peopleSearch: exaPeopleSearch('fake'),
            decision: null,
          }).catch((error: unknown) => {
            expect(error).toBeInstanceOf(SearchUnavailableError);
            return { status: 'down', candidates: [] };
          });
          const attempted = first === 'results' ? [first, people] : [first, second, people];
          const answered = attempted.some((value) => value === 'empty' || value === 'results');
          // Three first-wave queries use five calls when both web vendors are empty.
          // The three looser queries then hit the eight-call allowance.
          const cutOff = attempted.every((value) => value === 'empty');
          const failed = attempted.some((value) => value !== 'empty' && value !== 'results');
          expect(result.status, attempted.join(', ')).toBe(
            !answered ? 'down' : failed || cutOff ? 'partial' : 'complete',
          );
          expect(result.candidates.length > 0).toBe(attempted.includes('results'));
        }
      }
    }
  });

  it('reports partial when company search finds nothing after a provider failure', async () => {
    state.call.mockImplementation(async ({ url }: { url: string }) =>
      reply(url.includes('serper.dev') ? 401 : 'empty'),
    );
    const lookup = await findCompanySite({
      search: withFallback(serperSearch('fake'), serpApiSearch('fake'))!,
      decision: null,
      name: person.company,
    });
    expect(lookup).toMatchObject({ candidates: [], status: 'partial' });
  });

  it('uses plain wording for each state', () => {
    expect(lookupMessage('down', '')).toBe(
      'Search is down. Your details are kept. Scan their QR or paste their link.',
    );
    expect(lookupMessage('partial', '')).toBe(
      'Search is only partly working. No profile found yet.',
    );
    expect(lookupMessage('complete', '', 'No sites')).toBe('No sites');
    expect(profileSearchHint('Mira', '')).toBe('Add a company to search.');
    expect(profileSearchHint('Mira', person.company)).toBeUndefined();
  });

  it('skips a backed-off provider but probes one when every provider is skipped', async () => {
    const backedOff = { skipUntil: Date.now() + 60_000 };
    state.read.mockImplementation(async (provider) => (provider === 'serper' ? backedOff : null));
    state.call.mockResolvedValue(reply('empty'));
    const search = withFallback(serperSearch('fake'), serpApiSearch('fake'))!;
    await expect(search('fiction')).resolves.toMatchObject({ partial: true });
    expect(state.call).toHaveBeenCalledTimes(1);
    expect(state.call.mock.calls[0]?.[0].url).toContain('serpapi.com');
    state.call.mockClear();
    state.read.mockResolvedValue(backedOff);
    await search('fiction');
    expect(state.call).toHaveBeenCalledTimes(1);
  });

  it('does not record or alert on an aborted losing request', async () => {
    const controller = new AbortController();
    state.call.mockImplementation(async () => {
      controller.abort();
      return reply(401);
    });
    await expect(serperSearch('fake')('fiction', { signal: controller.signal })).rejects.toThrow();
    expect(state.record).not.toHaveBeenCalled();
    expect(state.alert).not.toHaveBeenCalled();
  });
});

it('keeps an empty provider answer when the fallback is cut off without recording a failure', async () => {
  const controller = new AbortController();
  state.call.mockImplementation(async ({ url }: { url: string }) => {
    if (url.includes('serper.dev')) return reply('empty');
    controller.abort();
    throw new Error('fictional cancellation');
  });
  const search = withFallback(serperSearch('fake'), serpApiSearch('fake'))!;
  await expect(search('fiction', { signal: controller.signal })).resolves.toMatchObject({
    partial: true,
  });
  expect(state.record).toHaveBeenCalledTimes(1);
  expect(state.alert).not.toHaveBeenCalled();
});

it('does not bypass a web cooldown when people search is available', async () => {
  state.read.mockImplementation(async (provider) =>
    provider === 'exa_people' ? null : { skipUntil: Date.now() + 60_000 },
  );
  state.call.mockImplementation(async ({ url }: { url: string }) =>
    reply(url.includes('exa.ai') ? 'results' : 401),
  );
  const lookup = await findLinkedInProfile({
    ...person,
    search: withFallback(serperSearch('fake'), serpApiSearch('fake')),
    peopleSearch: exaPeopleSearch('fake'),
    decision: null,
  });
  expect(lookup).toMatchObject({
    status: 'partial',
    candidates: [expect.objectContaining({ url: profile.url })],
  });
  expect(state.call).toHaveBeenCalledTimes(1);
});

it('accepts a SerpApi success notice for zero results', async () => {
  state.call.mockResolvedValue({
    search_metadata: { status: 'Success' },
    error: "Google hasn't returned any results for this query.",
  });
  await expect(serpApiSearch('fake')('fiction')).resolves.toEqual([]);
});
it.each([
  ['Invalid API key', 401],
  ['You have run out of searches', 429],
])('maps a SerpApi 200 error to HTTP behaviour', async (error, status) => {
  state.call.mockResolvedValue({ error });
  await expect(serpApiSearch('fake')('fiction')).rejects.toMatchObject({
    detail: { status, reason: `http_${status}` },
  });
  expect(state.alert).toHaveBeenCalledWith(
    'search_unavailable',
    expect.objectContaining({ status }),
  );
});
it.each([braveSearch, serperSearch, serpApiSearch, exaSearch])(
  'rejects a 200 without the vendor envelope',
  async (vendor) => {
    state.call.mockResolvedValue({});
    await expect(vendor('fake')('fiction')).rejects.toMatchObject({
      detail: { reason: 'invalid_response' },
    });
  },
);
it('reads backoffs together and probes only once across a web-only lookup', async () => {
  state.readMany.mockResolvedValue([
    { skipUntil: Date.now() + 60_000 },
    { skipUntil: Date.now() + 60_000 },
  ]);
  state.call.mockResolvedValue(reply('empty'));
  const lookup = await findLinkedInProfile({
    ...person,
    search: withFallback(serperSearch('fake'), serpApiSearch('fake')),
    decision: null,
  });
  expect(lookup.status).toBe('partial');
  expect(state.readMany).toHaveBeenCalledExactlyOnceWith(['serper', 'serpapi']);
  expect(state.call).toHaveBeenCalledOnce();
});
it('records the company server deadline but does not record a disconnect', async () => {
  const deadline = new AbortController();
  state.call.mockImplementation(async () => {
    deadline.abort();
    throw new Error('fictional cancellation');
  });
  await expect(
    serperSearch('fake')('fiction', { deadline: deadline.signal }),
  ).rejects.toMatchObject({
    detail: { reason: 'timeout' },
  });
  expect(state.record).toHaveBeenCalledWith('serper', expect.any(Number), {
    reason: 'timeout',
    status: null,
  });
});

it.each([
  [braveSearch, { type: 'search' }],
  [braveSearch, { query: {} }],
  [serperSearch, { searchParameters: {} }],
  [exaSearch, { results: [] }],
  [
    serpApiSearch,
    {
      search_metadata: { status: 'Success' },
      search_information: { organic_results_state: 'Fully empty' },
    },
  ],
])('accepts recognised empty envelopes', async (vendor, envelope) => {
  state.call.mockResolvedValue(envelope);
  await expect(vendor('fictional-key')('fiction')).resolves.toEqual([]);
  expect(state.record).toHaveBeenCalledWith(expect.any(String), expect.any(Number));
});

it('rejects an unrelated SerpApi notice even when metadata says Success', async () => {
  state.call.mockResolvedValue({
    search_metadata: { status: 'Success' },
    search_information: { organic_results_state: 'Fully empty' },
    error: 'Unrecognised fictional error',
  });
  await expect(serpApiSearch('fictional-key')('fiction')).rejects.toMatchObject({
    detail: { reason: 'invalid_response' },
  });
});
