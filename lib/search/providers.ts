import { alert } from '@/lib/alert';
import { callFixedApi } from '@/lib/http/fixed-api';
import { withCache } from './cache';
import { recordProviderOutcome, type SearchProvider } from './state';
import {
  deferSearchWrite,
  inSearchLookup,
  lookupSkips,
  noteRealSearch,
  takeRecoveryProbe,
} from './lookup-scope';
import {
  markPartial,
  SearchUnavailableError,
  type PeopleSearchFn,
  type SearchFn,
  type SearchOptions,
  type SearchResult,
} from './types';

function clean(text: unknown): string {
  return typeof text === 'string'
    ? text
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collect(
  rows: unknown,
  map: (row: Record<string, unknown>) => SearchResult | null,
): SearchResult[] {
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw { reason: 'invalid_response' };
  return rows
    .map((row) => (row && typeof row === 'object' ? map(row as Record<string, unknown>) : null))
    .filter((r): r is SearchResult => r !== null && r.url.startsWith('https://'));
}

/** Auth, billing and quota statuses: a human has to fix these, so staff hear about the first one. */
const ALERT_STATUSES = new Set([401, 402, 403, 429]);
/** Timeouts and outages only alert once this many calls in a row have failed. */
const OUTAGE_STREAK = 3;
const ALERT_THROTTLE_MS = 3_600_000;

const streaks = new Map<string, number>();
// Throttle local logs. Staff email and the alert record have shared dedupe keys.
const lastAlert = new Map<string, number>();

/** Test hook: forget what has been alerted and counted. */
export function resetSearchAlerts(): void {
  streaks.clear();
  lastAlert.clear();
}

/** Alerts at most once per key per hour. */
function alertOnce(event: string, key: string, details: Record<string, unknown>): void {
  const now = Date.now();
  if (now - (lastAlert.get(`${event}:${key}`) ?? -Infinity) < ALERT_THROTTLE_MS) return;
  lastAlert.set(`${event}:${key}`, now);
  alert(event, details);
}

class SearchCallSkipped extends SearchUnavailableError {}

function tracked(provider: SearchProvider, search: SearchFn): SearchFn {
  const run: SearchFn = (query, options) =>
    inSearchLookup([provider], async () => {
      try {
        const results = await search(query, options);
        options?.signal?.throwIfAborted();
        options?.deadline?.throwIfAborted();
        options?.onAnswer?.();
        const at = Date.now();
        deferSearchWrite(async (available) => {
          streaks.delete(provider);
          return available && (await recordProviderOutcome(provider, at)) !== null;
        });
        return results;
      } catch (error) {
        if (options?.signal?.aborted) throw new SearchUnavailableError();
        if (error instanceof SearchUnavailableError) throw error;
        const raw = options?.deadline?.aborted
          ? { reason: 'timeout' }
          : (error as { status?: unknown; reason?: unknown } | null);
        const status =
          typeof raw?.status === 'number' &&
          Number.isInteger(raw.status) &&
          raw.status >= 100 &&
          raw.status <= 599
            ? raw.status
            : null;
        const reason = status
          ? `http_${status}`
          : raw?.reason === 'timeout' ||
              raw?.reason === 'network' ||
              raw?.reason === 'invalid_response'
            ? raw.reason
            : 'unknown';
        const failure = { status, reason };
        const at = Date.now();
        console.warn(JSON.stringify({ event: 'search_failed', provider, reason, status }));
        const detail = { provider, ...failure, streak: 0 };
        if (ALERT_STATUSES.has(status ?? 0)) reportFailure(detail);
        deferSearchWrite(async (available) => {
          const stored = available ? await recordProviderOutcome(provider, at, failure) : null;
          const streak = stored ?? (streaks.get(provider) ?? 0) + 1;
          if (stored === null) streaks.set(provider, streak);
          else streaks.delete(provider);
          if (!ALERT_STATUSES.has(status ?? 0)) reportFailure({ ...detail, streak });
          return stored !== null;
        });
        throw new SearchUnavailableError(detail);
      }
    });
  return Object.assign(run, { providers: [provider] });
}

function reportFailure(f: NonNullable<SearchUnavailableError['detail']>) {
  if (!ALERT_STATUSES.has(f.status ?? 0) && f.streak < OUTAGE_STREAK) return;
  alertOnce('search_unavailable', `${f.provider}:${f.reason}`, {
    provider: f.provider,
    status: f.status,
    reason: f.reason,
  });
}

async function callSearchApi(input: Parameters<typeof callFixedApi>[0], options?: SearchOptions) {
  const { signal, deadline } = options ?? {};
  const transport = signal && deadline ? AbortSignal.any([signal, deadline]) : (signal ?? deadline);
  if (transport?.aborted || options?.startProviderCall?.() === false) throw new SearchCallSkipped();
  if (!options?.probe) noteRealSearch();
  const data = await callFixedApi(transport ? { ...input, signal: transport } : input);
  if (!isObject(data)) throw { reason: 'invalid_response' };
  return data;
}

export function braveSearch(apiKey: string): SearchFn {
  return tracked('brave', async (query, options) => {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(options?.count ?? 8));
    const data = (await callSearchApi(
      {
        url: url.toString(),
        headers: { 'x-subscription-token': apiKey, accept: 'application/json' },
        timeoutMs: 8_000,
      },
      options,
    )) as { type?: unknown; web?: { results?: unknown }; query?: unknown; error?: unknown };
    if (data.error || (data.type !== 'search' && !isObject(data.web) && !isObject(data.query)))
      throw { reason: 'invalid_response' };
    return collect(data?.web?.results, (r) => ({
      url: String(r.url ?? ''),
      title: clean(r.title),
      snippet: clean(r.description),
    }));
  });
}

export function serperSearch(apiKey: string): SearchFn {
  return tracked('serper', async (query, options) => {
    const data = (await callSearchApi(
      {
        url: 'https://google.serper.dev/search',
        headers: { 'x-api-key': apiKey },
        body: { q: query, num: options?.count ?? 8 },
        timeoutMs: 8_000,
      },
      options,
    )) as { organic?: unknown; searchParameters?: unknown; error?: unknown };
    if (data.error || (!Array.isArray(data.organic) && !isObject(data.searchParameters)))
      throw { reason: 'invalid_response' };
    return collect(data?.organic, (r) => ({
      url: String(r.link ?? ''),
      title: clean(r.title),
      snippet: clean(r.snippet),
    }));
  });
}

/** SerpApi (serpapi.com): Google results too. The key travels in the query string, so the URL is never logged. */
export function serpApiSearch(apiKey: string): SearchFn {
  return tracked('serpapi', async (query, options) => {
    const url = new URL('https://serpapi.com/search.json');
    // google_light returns the same organic results in a fraction of the time.
    url.searchParams.set('engine', 'google_light');
    url.searchParams.set('q', query);
    url.searchParams.set('num', String(options?.count ?? 8));
    url.searchParams.set('api_key', apiKey);
    const data = (await callSearchApi(
      {
        url: url.toString(),
        headers: {},
        timeoutMs: 12_000,
      },
      options,
    )) as {
      organic_results?: unknown;
      search_metadata?: { status?: string };
      error?: unknown;
    };
    const success = data.search_metadata?.status === 'Success';
    if (data.error) {
      const notice = typeof data.error === 'string' ? data.error : '';
      if (/invalid api key/i.test(notice)) throw { status: 401 };
      if (/run out of searches/i.test(notice)) throw { status: 429 };
      if (
        success &&
        data.organic_results === undefined &&
        /^Google hasn['’]t returned any results for this query\.?$/i.test(notice.trim())
      )
        return [];
      throw { reason: 'invalid_response' };
    }
    if (
      (data.search_metadata?.status && !success) ||
      (!success && !Array.isArray(data.organic_results))
    )
      throw { reason: 'invalid_response' };
    return collect(data?.organic_results, (r) => ({
      url: String(r.link ?? ''),
      title: clean(r.title),
      snippet: clean(r.snippet),
    }));
  });
}

/**
 * Exa (exa.ai). Exa takes no `site:` operator: it is lifted out of the query and sent as
 * `includeDomains` (a host with a path prefix, such as linkedin.com/in, is allowed there).
 */
export function exaQuery(query: string): { text: string; domains: string[] } {
  const domains: string[] = [];
  const text = query
    .replace(/(^|\s)site:(\S+)/gi, (_, lead: string, domain: string) => {
      domains.push(domain.replace(/^https?:\/\//i, ''));
      return lead;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { text, domains };
}

export function exaSearch(apiKey: string): SearchFn {
  return tracked('exa', async (query, options) => {
    const { text, domains } = exaQuery(query);
    const data = (await callSearchApi(
      {
        url: 'https://api.exa.ai/search',
        headers: { 'x-api-key': apiKey },
        body: {
          query: text,
          type: 'auto',
          numResults: options?.count ?? 8,
          contents: { highlights: { maxCharacters: 400 } },
          ...(domains.length > 0 ? { includeDomains: domains } : {}),
        },
        timeoutMs: 10_000,
      },
      options,
    )) as { results?: unknown; error?: unknown };
    if (data.error) throw { reason: 'invalid_response' };
    return exaResults(data.results);
  });
}

function exaResults(rows: unknown): SearchResult[] {
  if (!Array.isArray(rows)) throw { reason: 'invalid_response' };
  return collect(rows, (r) => ({
    url: String(r.url ?? ''),
    title: clean(r.title),
    snippet: clean(Array.isArray(r.highlights) ? r.highlights.join(' ') : r.text),
  }));
}

export function exaPeopleSearch(apiKey: string): PeopleSearchFn {
  const provider = 'exa_people';
  const search = withCache(
    tracked(provider, async (query, options) => {
      const data = (await callSearchApi(
        {
          url: 'https://api.exa.ai/search',
          headers: { 'x-api-key': apiKey },
          body: {
            query,
            category: 'people',
            numResults: options?.count ?? 10,
            contents: { highlights: { maxCharacters: 400 } },
            includeDomains: ['linkedin.com/in'],
          },
          timeoutMs: 10_000,
        },
        options,
      )) as { results?: unknown; error?: unknown };
      if (data.error) throw { reason: 'invalid_response' };
      return exaResults(data.results);
    }),
  );

  const run: PeopleSearchFn = async ({ name, altName, company, title, place }, options) =>
    inSearchLookup([provider], async () => {
      const query = [
        `Find the LinkedIn profile for ${name}${altName ? ` (also written ${altName})` : ''}${company ? ` at ${company}` : ''}.`,
        title && `Job title: ${title}.`,
        place && `Location: ${place}.`,
      ]
        .filter(Boolean)
        .join(' ');
      if (
        !options?.probe &&
        ((await lookupSkips())?.get(provider) ?? 0) > Date.now() &&
        !(options?.onlyProvider && takeRecoveryProbe())
      )
        throw new SearchCallSkipped();
      return search(query, options);
    });
  return Object.assign(run, { providers: [provider] });
}

/**
 * Canned results for local work with no search account. Deterministic and clearly
 * fake (`.example` hosts); one right answer, one look-alike, one directory. It exists
 * so the screens and the flow can be walked through; it never runs in production
 * because SEARCH_PROVIDER has to be set to `mock` on purpose.
 */
export const mockSearch: SearchFn = async (query) => {
  const linkedin = /site:linkedin\.com\/in/i.test(query);
  const quoted = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  if (linkedin) {
    const name = quoted[0] ?? 'Alex Morgan';
    const company = quoted[1] ?? 'Northgate Group';
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
    return [
      {
        url: `https://www.linkedin.com/in/${slug}-1a2b3c`,
        title: `${name} - Director - ${company} | LinkedIn`,
        snippet: `${company}. ${name} is a director. Manchester, United Kingdom.`,
      },
      {
        url: `https://www.linkedin.com/in/${slug}-9z8y7x`,
        title: `${name} - Consultant - Ridgeway Advisory | LinkedIn`,
        snippet: `Consultant at Ridgeway Advisory. London.`,
      },
      {
        url: `https://www.linkedin.com/in/${slug}-44dd55`,
        title: `${name} | LinkedIn`,
        snippet: `Professional profile. United Kingdom.`,
      },
    ];
  }
  const raw = query.replace(/official website/i, '').trim();
  const host =
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 24) || 'company';
  return [
    {
      url: `https://www.${host}.example/`,
      title: `${raw} | Official site`,
      snippet: `${raw}: what we do, our team and how to contact us.`,
    },
    {
      url: `https://www.companies-directory.example/${host}`,
      title: `${raw} - company profile, filings and directors`,
      snippet: `Company profile listing for ${raw}.`,
    },
    {
      url: `https://www.${host}-group.example/`,
      title: `${raw} Group | Different business`,
      snippet: `A different organisation with a similar name.`,
    },
  ];
};

export function searchFor(
  provider: 'brave' | 'serper' | 'serpapi' | 'exa' | 'mock' | undefined,
  apiKey: string | undefined,
): SearchFn | null {
  if (provider === 'mock') return mockSearch;
  if (provider === 'exa' && apiKey) return exaSearch(apiKey);
  if (provider === 'brave' && apiKey) return braveSearch(apiKey);
  if (provider === 'serper' && apiKey) return serperSearch(apiKey);
  if (provider === 'serpapi' && apiKey) return serpApiSearch(apiKey);
  return null;
}

/**
 * The first result wins. Failed, skipped and cut-off calls make a surviving answer partial.
 * Callers that received no answer at all still get SearchUnavailableError.
 */
export function withFallback(...searches: (SearchFn | null)[]): SearchFn | null {
  const chain = searches.filter((s): s is SearchFn => s !== null);
  if (chain.length === 0) return null;
  const providers = chain.flatMap((search) => search.providers ?? []);
  const run: SearchFn = (query, options) =>
    inSearchLookup(providers, async () => {
      let answered = false;
      let incomplete = false;
      const failures: NonNullable<SearchUnavailableError['detail']>[] = [];
      const states = options?.probe ? undefined : await lookupSkips();
      const skips = chain.map((search) => {
        const provider = search.providers?.[0];
        return provider ? (states?.get(provider) ?? 0) : 0;
      });
      const now = Date.now();
      const peopleReady = options?.peopleAvailable && (states?.get('exa_people') ?? 0) <= now;
      const probe =
        skips.every((until) => until > now) && !peopleReady && takeRecoveryProbe()
          ? skips.indexOf(Math.min(...skips))
          : -1;
      for (const [index, search] of chain.entries()) {
        if (options?.signal?.aborted || options?.deadline?.aborted) {
          incomplete = true;
          break;
        }
        if (skips[index]! > now && index !== probe) {
          incomplete = true;
          continue;
        }
        try {
          const results = await search(query, options);
          answered = true;
          options?.onAnswer?.();
          incomplete ||= results.partial === true;
          if (results.length > 0) return incomplete ? markPartial(results) : results;
        } catch (error) {
          if (!(error instanceof SearchUnavailableError)) throw error;
          incomplete = true;
          if (error.detail) failures.push(error.detail);
          if (error instanceof SearchCallSkipped) break;
        }
      }
      if (!answered) {
        const providers = [...new Set(failures.map((f) => f.provider))];
        if (providers.length && !options?.signal?.aborted)
          alertOnce('search_all_down', 'all', { providers });
        throw new SearchUnavailableError();
      }
      return incomplete ? markPartial([]) : [];
    });
  return Object.assign(run, { providers });
}
