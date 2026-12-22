import 'server-only';
import { env } from '@/lib/env';
import { peopleSearchKey } from '@/lib/env.schema';
import { withCache } from './cache';
import { exaPeopleSearch, searchFor, withFallback } from './providers';
import type { PeopleSearchFn, SearchFn } from './types';

let cached: SearchFn | null | undefined;
let cachedPeople: PeopleSearchFn | undefined;

export function peopleSearchClient(): PeopleSearchFn | undefined {
  const key = peopleSearchKey(env);
  if (key) return (cachedPeople ??= exaPeopleSearch(key));
}

export function searchClient(): SearchFn | null {
  if (cached === undefined) {
    const search = withFallback(
      searchFor(env.SEARCH_PROVIDER, env.SEARCH_API_KEY),
      searchFor(env.SEARCH_FALLBACK_PROVIDER, env.SEARCH_FALLBACK_API_KEY),
      searchFor(env.SEARCH_FALLBACK2_PROVIDER, env.SEARCH_FALLBACK2_API_KEY),
    );
    cached = search ? withCache(search) : null;
  }
  return cached;
}
