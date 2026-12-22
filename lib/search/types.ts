import type { SearchProvider } from './state';

export type SearchResult = { url: string; title: string; snippet: string };

export type LookupStatus = 'complete' | 'partial' | 'down';

export type SearchResults = SearchResult[] & { readonly partial?: true };

/** Preserve the array contract for callers that only consume results. */
export function markPartial(results: SearchResults): SearchResults {
  return Object.defineProperty([...results], 'partial', { value: true });
}

export type SearchOptions = {
  count?: number;
  bypassCache?: boolean;
  signal?: AbortSignal;
  /** Server deadline, distinct from the caller leaving. */
  deadline?: AbortSignal;
  /** An operational probe must exercise the provider even during its cooldown. */
  probe?: boolean;
  /** Whether Exa People is an alternative to the web chain. */
  peopleAvailable?: boolean;
  /** Records an answer even when a later provider is cut off. */
  onAnswer?: () => void;
  /** Called just before a provider request. False means the lookup has used its allowance. */
  startProviderCall?: () => boolean;
};

export type PeopleSearchFn = ((
  person: {
    name: string;
    altName?: string | null;
    company?: string | null;
    title?: string;
    place?: string;
  },
  options?: SearchOptions & {
    /** If people search is the only provider, keep probing for recovery. */
    onlyProvider?: boolean;
  },
) => Promise<SearchResults>) & { providers?: readonly SearchProvider[] };

/** The search vendor could not answer (bad key, quota, outage, timeout). Not the same as "found nothing". */
export class SearchUnavailableError extends Error {
  /** Which vendor failed and how (status or reason only, never the key or the query). */
  constructor(
    readonly detail?: { provider: string; status: number | null; reason: string; streak: number },
  ) {
    super('search_unavailable');
    this.name = 'SearchUnavailableError';
  }
}

/**
 * One web search. An empty answer may be partial when a fallback failed or was skipped.
 * SearchUnavailableError means no provider answered.
 */
export type SearchFn = ((query: string, options?: SearchOptions) => Promise<SearchResults>) & {
  providers?: readonly SearchProvider[];
};
