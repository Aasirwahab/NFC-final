import { alert } from '@/lib/alert';
import { callFixedApi } from '@/lib/http/fixed-api';
import { withCache } from './cache';
import {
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

function collect(
  rows: unknown,
  map: (row: Record<string, unknown>) => SearchResult | null,
): SearchResult[] {
  if (!Array.isArray(rows)) return [];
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
// shortcut: per server instance memory, so N instances can send N alerts an hour; share it via Redis (lib/security/once) if that gets noisy.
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

function succeeded(provider: string): void {
  streaks.delete(provider);
}

class SearchCallSkipped extends SearchUnavailableError {}

/** Logs why a vendor call failed (status or reason only, never the key or the query). */
function unavailable(provider: string, error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return new SearchUnavailableError();
  if (error instanceof SearchUnavailableError) return error;
  const reason = (error as { reason?: string } | null)?.reason ?? 'unknown';
  const status = (error as { status?: number } | null)?.status ?? null;
  const streak = (streaks.get(provider) ?? 0) + 1;
  streaks.set(provider, streak);
  console.warn(JSON.stringify({ event: 'search_failed', provider, reason, status }));
  return new SearchUnavailableError({ provider, status, reason, streak });
}

function reportFailure(f: NonNullable<SearchUnavailableError['detail']>, fallbackUsed: boolean) {
  if (!ALERT_STATUSES.has(f.status ?? 0) && f.streak < OUTAGE_STREAK) return;
  const reason = f.status ? `http_${f.status}` : f.reason;
  alertOnce('search_unavailable', `${f.provider}:${reason}`, {
    provider: f.provider,
    status: f.status,
    reason,
    fallbackUsed,
  });
}

function callSearchApi(input: Parameters<typeof callFixedApi>[0], options?: SearchOptions) {
  options?.signal?.throwIfAborted();
  if (options?.startProviderCall?.() === false) throw new SearchCallSkipped();
  return callFixedApi(options?.signal ? { ...input, signal: options.signal } : input);
}

export function braveSearch(apiKey: string): SearchFn {
  return async (query, options) => {
    try {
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
      )) as { web?: { results?: unknown } };
      const results = collect(data?.web?.results, (r) => ({
        url: String(r.url ?? ''),
        title: clean(r.title),
        snippet: clean(r.description),
      }));
      succeeded('brave');
      return results;
    } catch (error) {
      throw unavailable('brave', error, options?.signal);
    }
  };
}

export function serperSearch(apiKey: string): SearchFn {
  return async (query, options) => {
    try {
      const data = (await callSearchApi(
        {
          url: 'https://google.serper.dev/search',
          headers: { 'x-api-key': apiKey },
          body: { q: query, num: options?.count ?? 8 },
          timeoutMs: 8_000,
        },
        options,
      )) as { organic?: unknown };
      const results = collect(data?.organic, (r) => ({
        url: String(r.link ?? ''),
        title: clean(r.title),
        snippet: clean(r.snippet),
      }));
      succeeded('serper');
      return results;
    } catch (error) {
      throw unavailable('serper', error, options?.signal);
    }
  };
}

/** SerpApi (serpapi.com): Google results too. The key travels in the query string, so the URL is never logged. */
export function serpApiSearch(apiKey: string): SearchFn {
  return async (query, options) => {
    try {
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
      };
      const results = collect(data?.organic_results, (r) => ({
        url: String(r.link ?? ''),
        title: clean(r.title),
        snippet: clean(r.snippet),
      }));
      succeeded('serpapi');
      return results;
    } catch (error) {
      throw unavailable('serpapi', error, options?.signal);
    }
  };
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
  return async (query, options) => {
    try {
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
      )) as { results?: unknown };
      const results = exaResults(data?.results);
      succeeded('exa');
      return results;
    } catch (error) {
      throw unavailable('exa', error, options?.signal);
    }
  };
}

function exaResults(rows: unknown): SearchResult[] {
  return collect(rows, (r) => ({
    url: String(r.url ?? ''),
    title: clean(r.title),
    snippet: clean(Array.isArray(r.highlights) ? r.highlights.join(' ') : r.text),
  }));
}

export function exaPeopleSearch(apiKey: string): PeopleSearchFn {
  const provider = 'exa_people';
  const search = withCache(async (query, options) => {
    try {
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
      )) as { results?: unknown };
      const results = exaResults(data?.results);
      succeeded(provider);
      return results;
    } catch (error) {
      throw unavailable(provider, error, options?.signal);
    }
  });

  return async ({ name, altName, company, title, place }, options) => {
    const query = [
      `Find the LinkedIn profile for ${name}${altName ? ` (also written ${altName})` : ''}${company ? ` at ${company}` : ''}.`,
      title && `Job title: ${title}.`,
      place && `Location: ${place}.`,
    ]
      .filter(Boolean)
      .join(' ');
    try {
      return await search(query, options);
    } catch (error) {
      const detail = error instanceof SearchUnavailableError ? error.detail : undefined;
      if (detail) {
        const report = (fallbackUsed: boolean) => reportFailure(detail, fallbackUsed);
        if (options?.deferFailureAlert) options.deferFailureAlert(report);
        else report(false);
      }
      throw error;
    }
  };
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
 * Tries each search in turn; the first that returns anything wins. A dead vendor costs
 * one answer, not the feature. If every vendor that was tried failed, that is reported
 * as unavailable; if any one of them answered (even with nothing), the answer is "nothing found".
 */
export function withFallback(...searches: (SearchFn | null)[]): SearchFn | null {
  const chain = searches.filter((s): s is SearchFn => s !== null);
  if (chain.length === 0) return null;
  return async (query, options) => {
    let answered = false;
    const failures: NonNullable<SearchUnavailableError['detail']>[] = [];
    try {
      for (const search of chain) {
        if (options?.signal?.aborted) throw new SearchUnavailableError();
        try {
          const results = await search(query, options);
          answered = true;
          if (results.length > 0) return results;
        } catch (error) {
          if (!(error instanceof SearchUnavailableError)) throw error;
          if (error instanceof SearchCallSkipped) {
            if (answered) return [];
            throw error;
          }
          if (error.detail) failures.push(error.detail);
        }
      }
    } finally {
      // Staff are told after the chain has run, so the alert can say whether a fallback answered.
      for (const f of failures) reportFailure(f, answered);
    }
    if (options?.signal?.aborted) throw new SearchUnavailableError();
    if (!answered) {
      const providers = [...new Set(failures.map((f) => f.provider))];
      alertOnce('search_all_down', 'all', { providers });
      throw new SearchUnavailableError();
    }
    return [];
  };
}
