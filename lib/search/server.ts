import 'server-only';
import { env } from '@/lib/env';
import { peopleSearchKey } from '@/lib/env.schema';
import { withCache } from './cache';
import { exaPeopleSearch, searchFor, withFallback } from './providers';
import { SearchUnavailableError, type PeopleSearchFn, type SearchFn } from './types';
import type { SearchProvider } from './state';

let cached: SearchFn | null | undefined;
let cachedPeople: PeopleSearchFn | undefined;

export function peopleSearchClient(): PeopleSearchFn | undefined {
  const key = peopleSearchKey(env);
  if (key) return (cachedPeople ??= exaPeopleSearch(key));
}

function webSearches() {
  return [
    [env.SEARCH_PROVIDER, env.SEARCH_API_KEY],
    [env.SEARCH_FALLBACK_PROVIDER, env.SEARCH_FALLBACK_API_KEY],
    [env.SEARCH_FALLBACK2_PROVIDER, env.SEARCH_FALLBACK2_API_KEY],
  ] as const;
}

export function searchClient(): SearchFn | null {
  if (cached === undefined) {
    const search = withFallback(
      ...webSearches().map(([provider, key]) => searchFor(provider, key)),
    );
    cached = search ? withCache(search) : null;
  }
  return cached;
}

export function lookupSearchConfigured(): boolean {
  return Boolean(searchClient() || (env.PEOPLE_SEARCH_ENABLED && peopleSearchClient()));
}

type ProbeTarget = { provider: SearchProvider; search: SearchFn };
export type CheckResult = { label: string; ok: boolean; ms: number; reason: string };

export function searchProbeTargets(): ProbeTarget[] {
  const targets = new Map<SearchProvider, SearchFn>();
  for (const [provider, key] of webSearches()) {
    if (!provider || provider === 'mock' || targets.has(provider)) continue;
    const search = searchFor(provider, key);
    if (search) targets.set(provider, search);
  }
  const people = env.PEOPLE_SEARCH_ENABLED ? peopleSearchClient() : undefined;
  if (people) {
    targets.set('exa_people', (_, options) =>
      people({ name: 'Mira Starling', company: 'Orbit Teacups' }, options),
    );
  }
  return [...targets].map(([provider, search]) => ({ provider, search }));
}

export async function probeSearch({ provider, search }: ProbeTarget): Promise<CheckResult> {
  const at = Date.now();
  try {
    await search('Orbit Teacups fictional company', { count: 1, bypassCache: true, probe: true });
    return { label: provider, ok: true, ms: Date.now() - at, reason: 'Answered' };
  } catch (error) {
    const detail = error instanceof SearchUnavailableError ? error.detail : undefined;
    const reason =
      detail?.status === 401 || detail?.status === 403
        ? 'Key rejected'
        : detail?.status === 402
          ? 'Payment required'
          : detail?.status === 429
            ? 'Rate limited'
            : detail?.reason === 'timeout'
              ? 'Timed out'
              : 'Search failed';
    return { label: provider, ok: false, ms: Date.now() - at, reason };
  }
}
