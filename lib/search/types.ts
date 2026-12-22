export type SearchResult = { url: string; title: string; snippet: string };

export type SearchOptions = {
  count?: number;
  bypassCache?: boolean;
  signal?: AbortSignal;
  /** Called just before a provider request. False means the lookup has used its allowance. */
  startProviderCall?: () => boolean;
};

export type PeopleSearchFn = (
  person: {
    name: string;
    altName?: string | null;
    company?: string | null;
    title?: string;
    place?: string;
  },
  options?: SearchOptions & {
    deferFailureAlert?: (report: (fallbackUsed: boolean) => void) => void;
  },
) => Promise<SearchResult[]>;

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
 * One web search. Returns [] when it found nothing: a lookup with no results just means
 * "type it yourself". Throws SearchUnavailableError when the vendor itself failed, so the
 * rep is told the search is down instead of being shown a false "nothing found".
 */
export type SearchFn = (query: string, options?: SearchOptions) => Promise<SearchResult[]>;
