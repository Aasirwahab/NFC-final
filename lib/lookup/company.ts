import type { DecisionClient } from '@/lib/decisions/client';
import type { LookupStatus, SearchFn, SearchResult } from '@/lib/search/types';
import { candidateDomains, pageNamesCompany } from '@/lib/enrich/domain';
import { htmlToText } from '@/lib/enrich/html';
import { decisionText, RESULT_RULE } from './decision';

/**
 * "Which website is theirs?" The rep types the company, we search, Jev judges which
 * result is the official site, and the REP TAPS the answer: this only ever suggests.
 * PURE apart from the injected search and Jev.
 */

/** Social, marketplace, reference and aggregator hosts are never a company's own site. */
const NOT_A_SITE =
  /(^|\.)(linkedin|facebook|instagram|twitter|x|tiktok|youtube|pinterest|reddit|mercari|ebay|amazon|etsy|alibaba|aliexpress|walmart|wikipedia|crunchbase|glassdoor|indeed|yelp|trustpilot|zoominfo|bloomberg|opencorporates)\.[a-z.]+$|^(youtu\.be|t\.co)$/i;

/** A path that points at one listing or item, not at a company site. */
const ITEM_PATH =
  /\/(item|items|itm|dp|listing|listings|product|products|p|ip|gp)\/|[?&](item|itemid)=/i;

export type SiteCandidate = {
  url: string;
  domain: string;
  title: string;
  snippet: string;
  sourceUrl?: string;
  /** Jev's probability that this is the official site; null without an opinion. */
  score: number | null;
};

export type SiteLookup = {
  candidates: SiteCandidate[];
  likelyUrl: string | null;
  status: LookupStatus;
};

/** Above this, the top candidate is labelled "likely". Set from our own test cases (0.87 to 0.95 when right). */
export const LIKELY_SITE_CONFIDENCE = 0.75;
const MAX_CANDIDATES = 4;

function homepage(result: SearchResult): { url: string; domain: string } | null {
  try {
    const u = new URL(result.url);
    if (u.protocol !== 'https:' || NOT_A_SITE.test(u.hostname)) return null;
    if (ITEM_PATH.test(u.pathname + u.search)) return null;
    // Only the root domain is ever suggested, never a deep page.
    return { url: `${u.origin}/`, domain: u.hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

/** The first guessed domain whose own homepage names the company (the way research resolves it), or null. */
async function verifiedGuess(
  name: string,
  fetchPage: FetchPage,
): Promise<{ url: string; domain: string; title: string } | null> {
  const guesses = candidateDomains(name, 3);
  const settled = await Promise.all(
    guesses.map(async (domain) => {
      try {
        const page = await fetchPage(`https://${domain}/`);
        if (!page.ok) return null;
        const { title, description, text } = htmlToText(page.body);
        return pageNamesCompany(name, [title, description, text].join(' '))
          ? { url: `https://${domain}/`, domain, title: title ?? '' }
          : null;
      } catch {
        return null;
      }
    }),
  );
  return settled.find((g) => g !== null) ?? null;
}

type FetchPage = (url: string) => Promise<{ ok: boolean; body: string }>;

export async function findCompanySite(input: {
  search: SearchFn;
  decision: DecisionClient | null;
  likelyMin?: number;
  name: string;
  place?: string | null;
  /** When given, a guessed domain whose homepage names the company is shown first. */
  fetchPage?: FetchPage;
  includeSourceUrl?: boolean;
  bypassCache?: boolean;
  signal?: AbortSignal;
  deadline?: AbortSignal;
}): Promise<SiteLookup> {
  const [lookup, guess] = await Promise.all([
    searchSites(input),
    input.fetchPage ? verifiedGuess(input.name, input.fetchPage) : null,
  ]);
  if (!guess) return lookup;
  const rest = lookup.candidates.filter((c) => c.domain !== guess.domain);
  const known = lookup.candidates.find((c) => c.domain === guess.domain);
  const first: SiteCandidate = known ?? { ...guess, snippet: '', score: null };
  return { ...lookup, candidates: [first, ...rest].slice(0, MAX_CANDIDATES) };
}

async function searchSites(input: {
  search: SearchFn;
  decision: DecisionClient | null;
  likelyMin?: number;
  name: string;
  place?: string | null;
  includeSourceUrl?: boolean;
  bypassCache?: boolean;
  signal?: AbortSignal;
  deadline?: AbortSignal;
}): Promise<SiteLookup> {
  const place = input.place?.replace(/["\n\r\t]/g, ' ').trim();
  const name = input.name
    .replace(/["\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length < 2) return { candidates: [], likelyUrl: null, status: 'complete' };
  // "<name> company website" put the right site in the top 3 for 9 of 10 companies in a
  // 2026-09-29 test; adding "official website" or the place drove that down to 5 and 2.
  // The place still goes to Jev, which judges the candidates.
  const results = await input.search(`${name} company website`, {
    count: 10,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.deadline ? { deadline: input.deadline } : {}),
    ...(input.bypassCache ? { bypassCache: true } : {}),
  });

  const seen = new Set<string>();
  const candidates: SiteCandidate[] = [];
  for (const result of results) {
    const site = homepage(result);
    if (!site || seen.has(site.domain)) continue;
    seen.add(site.domain);
    candidates.push({
      ...site,
      title: result.title,
      snippet: result.snippet,
      ...(input.includeSourceUrl ? { sourceUrl: result.url } : {}),
      score: null,
    });
    if (candidates.length === MAX_CANDIDATES) break;
  }

  const status = results.partial ? 'partial' : 'complete';
  if (candidates.length === 0) return { candidates, likelyUrl: null, status };
  if (!input.decision || candidates.length === 1) {
    // One result, or no judge: show it, claim nothing.
    return { candidates, likelyUrl: null, status };
  }

  const options = Object.fromEntries(candidates.map((c, i) => [`c${i + 1}`, c.domain])) as Record<
    string,
    string
  >;
  const state =
    `Business named: ${decisionText(name)}${place ? ` (${decisionText(place)})` : ''}. Candidate search results:\n` +
    candidates
      .map(
        (c, i) =>
          `<result>${i + 1}. ${c.domain}: ${decisionText(`${c.title}. ${c.snippet}`)}</result>`,
      )
      .join('\n');

  const pick = await input.decision.pick(
    {
      state,
      question:
        RESULT_RULE +
        ' ' +
        'Which candidate is the official primary website of the business named above? Answer with its number label. Directory listings, review sites and similarly named businesses are not the official site.',
      options,
    },
    input.signal && input.deadline
      ? AbortSignal.any([input.signal, input.deadline])
      : (input.signal ?? input.deadline),
  );
  if (!pick) return { candidates, likelyUrl: null, status };

  const byLabel = new Map<string, SiteCandidate>(candidates.map((c, i) => [`c${i + 1}`, c]));
  for (const [label, c] of byLabel) c.score = pick.probabilities[label] ?? null;
  const chosen = pick.choice === 'other' ? null : (byLabel.get(pick.choice) ?? null);

  candidates.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const likely =
    chosen && pick.confidence >= (input.likelyMin ?? LIKELY_SITE_CONFIDENCE) ? chosen : null;
  return { candidates, likelyUrl: likely?.url ?? null, status };
}
