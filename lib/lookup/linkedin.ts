import { inSearchLookup } from '@/lib/search/lookup-scope';
import type { DecisionClient } from '@/lib/decisions/client';
import {
  SearchUnavailableError,
  type LookupStatus,
  type PeopleSearchFn,
  type SearchFn,
  type SearchOptions,
  type SearchResults,
} from '@/lib/search/types';
import { decisionText, RESULT_RULE } from './decision';

/**
 * "Which LinkedIn profile is theirs?" Search-result text only: we NEVER load
 * LinkedIn (lib/http/safe-fetch refuses it). The rep taps the right candidate and
 * we keep only that link; nothing below is stored.
 *
 * The person's NAME is compared here in plain code and blanked out before Jev sees
 * the result, so the decision model only judges whether the employer text matches
 * the company (business-level text). PURE apart from the injected search and Jev.
 */

export type ProfileLabel = 'exact_match' | 'colleague' | 'namesake' | 'ambiguous' | 'unrelated';
/** `close`: the first name is one typo away (Zaid / Zaidh). Counts as a match but never reaches "Likely" on its own. */
export type NameRelation = 'same' | 'alias' | 'close' | 'different';
type CompanyRelation =
  'same_company' | 'similar_name_different_company' | 'different_company' | 'not_stated';

export type ProfileCandidate = {
  url: string;
  headline: string;
  snippet: string;
  label: ProfileLabel;
  /** 0 to 1, for ordering only. */
  score: number;
};

export type ProfileLookup = {
  candidates: ProfileCandidate[];
  likelyUrl: string | null;
  status: LookupStatus;
};

// ---------------------------------------------------------------- names

const ALIASES: readonly (readonly string[])[] = [
  ['robert', 'rob', 'bob', 'bobby', 'robbie'],
  ['william', 'will', 'bill', 'billy'],
  ['richard', 'rich', 'rick', 'dick', 'richie'],
  ['james', 'jim', 'jimmy', 'jamie'],
  ['john', 'jon', 'johnny', 'jack'],
  ['michael', 'mike', 'mick', 'mikey'],
  ['thomas', 'tom', 'tommy'],
  ['christopher', 'chris'],
  ['elizabeth', 'liz', 'beth', 'lizzie', 'eliza'],
  ['katherine', 'catherine', 'kate', 'katie', 'kath'],
  ['margaret', 'maggie', 'meg', 'peggy'],
  ['alexander', 'alex', 'sandy'],
  ['alexandra', 'alex', 'sandra'],
  ['samuel', 'sam'],
  ['daniel', 'dan', 'danny'],
  ['matthew', 'matt'],
  ['andrew', 'andy', 'drew'],
  ['nicholas', 'nick'],
  ['jonathan', 'jon'],
  ['stephen', 'steven', 'steve'],
  ['edward', 'ed', 'eddie', 'ted'],
  ['benjamin', 'ben'],
  ['joseph', 'joe'],
  ['jennifer', 'jen', 'jenny'],
  ['rebecca', 'becky', 'becca'],
  ['victoria', 'vicky', 'tori'],
];

export function normaliseName(text: string): string[] {
  return (
    text
      .normalize('NFD')
      // Accents are dropped from LATIN letters only (José = Jose); Cyrillic ё stays apart from е.
      .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
      .toLowerCase()
      // Any script's letters AND its marks survive (Мария, محمد, अमीत vs अमित stay distinct);
      // only Latin accents were dropped above.
      .replace(/[^\p{L}\p{M}\s'-]/gu, ' ')
      .split(/\s+/)
      .map((t) => t.replace(/^['-]+|['-]+$/g, ''))
      .filter(
        (t) =>
          t.length > 0 &&
          !['mr', 'mrs', 'ms', 'dr', 'prof', 'sir', 'mba', 'cfa', 'frics', 'mrics', 'phd'].includes(
            t,
          ),
      )
  );
}

/** True when a and b differ by at most one inserted, dropped or changed letter. */
function oneTypoApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

function sameFirst(a: string, b: string): 'same' | 'alias' | 'close' | 'different' {
  if (a === b) return 'same';
  if (ALIASES.some((group) => group.includes(a) && group.includes(b))) return 'alias';
  // Short names (Sam / Sarah, Dan / Dana) are different people one letter apart.
  return a.length >= 4 && b.length >= 4 && oneTypoApart(a, b) ? 'close' : 'different';
}

/** How the typed name relates to the name at the start of a result title. Deterministic. */
export function nameRelation(typed: string, candidateName: string): NameRelation {
  // "Sarah Jones, CPA" -> "Sarah Jones"; apostrophes dropped so O'Neill = ONeill.
  // "Li, Wei" (one word, comma, a given name that is not a credential) is "Wei Li": at most "close".
  const lastFirst = candidateName.match(/^\s*([^\s,]+),\s*([^,]+?)\s*$/);
  const swapped = !!lastFirst && !/^[A-Z.]{2,}$/.test(lastFirst[2]!);
  const rawName = swapped ? `${lastFirst![2]} ${lastFirst![1]}` : candidateName.split(',')[0]!;
  const t = normaliseName(typed.replace(/'/g, ''));
  const c = normaliseName(rawName.replace(/'/g, ''));
  if (t.length === 0 || c.length === 0) return 'different';
  if (swapped) return nameRelation(typed, rawName) === 'different' ? 'different' : 'close';
  const tFirst = t[0]!;
  const tLast = t[t.length - 1]!;
  const cFirst = c[0]!;
  const cLast = c[c.length - 1]!;
  if (c.length === 1) return 'different'; // a lone name on a profile is never enough
  // Only a first name typed (with the company): a matching first name is at most "close",
  // so it can be suggested but never becomes "Likely" on its own.
  if (t.length === 1) return sameFirst(tFirst, cFirst) === 'different' ? 'different' : 'close';
  // A romanised name written the other way round (Wang Xiaoming / Xiaoming Wang): the same two
  // words, but family and given name swapped can also be two different people, so at most "close".
  if (t.length === 2 && c.length === 2 && tFirst === cLast && tLast === cFirst) return 'close';
  if (tLast !== cLast) {
    // Compound surnames: "María García López" typed, "Maria Garcia" on the profile (or the
    // reverse). The shared token may just as well be a MIDDLE name ("John James Smith" vs
    // "John James"), so this is at most "close": suggested, never "Likely" on its own.
    const compound = t.slice(1).includes(cLast) || c.slice(1).includes(tLast);
    if (!compound) return 'different';
    return sameFirst(tFirst, cFirst) === 'different' ? 'different' : 'close';
  }
  return sameFirst(tFirst, cFirst);
}

// -------------------------------------------------------------- results

/** Canonical form of a profile link; null for anything that is not a person's profile. */
export function profileUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/in\/([^/?#]+)/i);
    return m ? `https://www.linkedin.com/in/${m[1]}` : null;
  } catch {
    return null;
  }
}

/** "Name - Role - Company | LinkedIn" -> the pieces. */
export function splitHeadline(title: string): { name: string; rest: string } {
  const cleaned = title.replace(/\s*[|·]\s*LinkedIn.*$/i, '').trim();
  const [first, ...rest] = cleaned.split(/\s+(?:[-–—]|\|)\s+/);
  return { name: (first ?? '').trim(), rest: rest.join(' - ').trim() };
}

/** Shown to the rep. */
const MAX_CANDIDATES = 5;
/** Scored before cutting to MAX_CANDIDATES, so the right person ranked 6th by the search is not lost. */
const POOL = 15;
/** Per search wave; two waves stay well inside the route's 30s. A cut-off wave never yields "Likely". */
const WAVE_MS = 12_000;
/** Both waves together stay inside this; the looser wave gets whatever the first one left. */
const TOTAL_MS = 20_000;
const PEOPLE_FIRST_WAVE_MS = 3_000;
const PEOPLE_TOTAL_MS = 5_000;
const LOOSE_WAVE_MIN_MS = 1_500;
const MAX_PROVIDER_CALLS = 8;

type Settled<T> = PromiseSettledResult<T> | { status: 'timeout' };

/** The promise's outcome, or "timeout" if it has not settled within ms. */
async function settleWithin<T>(
  pending: Promise<T>,
  ms: number,
  controller?: AbortController,
): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => {
      resolve({ status: 'timeout' });
      controller?.abort();
    }, ms);
  });
  try {
    return await Promise.race([
      pending.then(
        (value): Settled<T> => ({ status: 'fulfilled', value }),
        (reason: unknown): Settled<T> => ({ status: 'rejected', reason }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function settleBefore<T>(
  run: (signal: AbortSignal) => Promise<T>,
  deadline: number,
  signal?: AbortSignal,
): Promise<Settled<T>> {
  const remaining = deadline - Date.now();
  if (signal?.aborted || remaining <= 0) return { status: 'timeout' };
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  return settleWithin(run(combined), remaining, controller);
}

/** "Bluewave Logistics Limited" -> "Bluewave Logistics": profiles rarely carry the legal suffix. */
export function searchCompany(company: string): string {
  const trimmed = company
    .replace(/\.(com|co\.uk|uk|io|net|org)$/i, '') // "Webvoxel.com" is how people write it, "Webvoxel" is on the profile
    .replace(/[\s,.]+(ltd|limited|llp|llc|inc|plc|corp|co)\.?$/i, '')
    .trim();
  return trimmed || company;
}
export const LIKELY_MIN = 0.7;

/** Text going inside a quoted search phrase: no quotes, operators or line breaks. */
export function phrase(text: string): string {
  return text
    .replace(/["\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** What the rep picked about the lead: business-level text only, never personal details. */
export type LeadContext = { niche?: string | null; problems?: string[] };

type ProfileLookupInput = {
  search: SearchFn | null;
  peopleSearch?: PeopleSearchFn;
  onProviderCalls?: (count: number) => void;
  decision: DecisionClient | null;
  likelyMin?: number;
  name: string;
  /** The standard romanisation of a non-Latin name from a card scan: profiles are often in Latin. */
  altName?: string | null;
  company?: string | null;
  title?: string;
  place?: string;
  /** The industry and problems picked on the capture screen: they help order namesakes. */
  context?: LeadContext;
  /** Per search wave; tests shorten it. */
  waveMs?: number;
  signal?: AbortSignal;
};

export function findLinkedInProfile(input: ProfileLookupInput): Promise<ProfileLookup> {
  return inSearchLookup(
    [...(input.search?.providers ?? []), ...(input.peopleSearch?.providers ?? [])],
    () => findProfile(input),
  );
}

async function findProfile(input: ProfileLookupInput): Promise<ProfileLookup> {
  const likelyMin = input.decision ? (input.likelyMin ?? LIKELY_MIN) : LIKELY_MIN;
  const startedAt = Date.now();
  const { search, peopleSearch } = input;
  const waveMs = input.waveMs ?? WAVE_MS;
  const deadline = startedAt + (peopleSearch ? PEOPLE_TOTAL_MS : TOTAL_MS);
  const firstDeadline = startedAt + Math.min(waveMs, PEOPLE_FIRST_WAVE_MS);
  let incomplete = false;
  let providerCalls = 0;
  if (peopleSearch) input.onProviderCalls?.(0);
  const startProviderCall = () => {
    if (providerCalls >= MAX_PROVIDER_CALLS) {
      incomplete = true;
      return false;
    }
    providerCalls++;
    input.onProviderCalls?.(providerCalls);
    return true;
  };
  let hadAnswer = false;
  const onAnswer = () => {
    hadAnswer = true;
  };
  const searchBefore = (run: (options: SearchOptions) => Promise<SearchResults>, until: number) =>
    settleBefore(
      async (signal) =>
        run({
          count: 10,
          signal,
          onAnswer,
          ...(peopleSearch ? { startProviderCall } : {}),
          ...(peopleSearch?.providers?.length ? { peopleAvailable: true } : {}),
        }),
      until,
      input.signal,
    );
  const company = input.company?.trim() ? searchCompany(input.company.trim()) : null;
  // Two shapes, measured on 8 well-known people (2026-09-29): the plain phrase query
  // found more profiles; the site: one finds others. Both run together and BOTH are kept:
  // keeping only the plain one let a single namesake hide the right person (review 2026-12-04).
  const plain = `"${phrase(input.name)}"${company ? ` "${phrase(company)}"` : ''} LinkedIn`;
  const scoped = `site:linkedin.com/in "${phrase(input.name)}"${company ? ` "${phrase(company)}"` : ''}`;
  // A failed or cut-off query may have hidden a namesake, so the rep picks from any answers.
  const alt = input.altName?.trim();
  const altName = alt && alt.toLowerCase() !== input.name.trim().toLowerCase() ? alt : null;
  const names = altName ? [input.name, altName] : [input.name];
  const queries = [plain, scoped];
  if (altName)
    queries.push(`"${phrase(altName)}"${company ? ` "${phrase(company)}"` : ''} LinkedIn`);
  // The best relation of the profile's name to ANY name we hold for the person.
  const order: NameRelation[] = ['same', 'alias', 'close', 'different'];
  const relationTo = (candidate: string): NameRelation =>
    names
      .map((n) => nameRelation(n, candidate))
      .reduce((best, r) => (order.indexOf(r) < order.indexOf(best) ? r : best), 'different');
  const firstSearches = search
    ? queries.map((q) =>
        searchBefore(
          (options) => search(q, options),
          peopleSearch ? firstDeadline : startedAt + waveMs,
        ),
      )
    : [];
  if (peopleSearch) {
    const person = { name: input.name, altName, company, title: input.title, place: input.place };
    firstSearches.push(
      searchBefore(
        (options) =>
          peopleSearch(person, {
            ...options,
            onlyProvider: !search,
          }),
        firstDeadline,
      ),
    );
  }
  const firstWave = await Promise.all(firstSearches);
  if (!hadAnswer && !firstWave.some((r) => r.status === 'fulfilled')) {
    const failed = firstWave.find((r) => r.status === 'rejected');
    throw failed ? failed.reason : new SearchUnavailableError();
  }
  const missed = (r: Settled<SearchResults>) => r.status !== 'fulfilled' || r.value.partial;
  if (firstWave.some(missed)) incomplete = true;
  let results = firstWave.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));

  // No profile with this person's exact name yet (a nickname, a typo, a middle name, a
  // company the profile does not mention, or a different spelling of it): ask looser
  // questions at once. One drops the company; the other keeps only the surname exact.
  const nameFound = results.some((r) => {
    if (!profileUrl(r.url)) return false;
    const rel = relationTo(splitHeadline(r.title).name);
    return rel === 'same' || rel === 'alias';
  });
  const looseMs = Math.min(waveMs, deadline - Date.now());
  if (search && !nameFound && looseMs < (peopleSearch ? LOOSE_WAVE_MIN_MS : 1)) incomplete = true;
  if (search && !nameFound && (peopleSearch ? looseMs >= LOOSE_WAVE_MIN_MS : looseMs > 0)) {
    const nameTokens = normaliseName(input.name.replace(/'/g, ''));
    const first = nameTokens[0];
    const last = nameTokens.length > 1 ? nameTokens[nameTokens.length - 1] : null;
    // The third has no quotes at all, for spellings a quoted phrase cannot match (ONeill).
    const loose = [
      `site:linkedin.com/in "${phrase(input.name)}"`,
      `site:linkedin.com/in ${phrase(input.name)}`,
    ];
    if (first && last) {
      loose.push(`site:linkedin.com/in "${last}" ${first}${company ? ` ${phrase(company)}` : ''}`);
    }
    // The romanised spelling gets the same looser searches (profiles are often in Latin).
    if (altName) {
      loose.push(`site:linkedin.com/in "${phrase(altName)}"`);
      const altTokens = normaliseName(altName.replace(/'/g, ''));
      const altFirst = altTokens[0];
      const altLast = altTokens.length > 1 ? altTokens[altTokens.length - 1] : null;
      if (altFirst && altLast) {
        loose.push(
          `site:linkedin.com/in "${altLast}" ${altFirst}${company ? ` ${phrase(company)}` : ''}`,
        );
      }
    }
    const settled = await Promise.all(
      loose.map((q) =>
        searchBefore((options) => search(q, options), Math.min(deadline, Date.now() + looseMs)),
      ),
    );
    if (settled.some(missed)) incomplete = true;
    results = [...results, ...settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))];
  }

  const byUrl = new Map<string, number>();
  const parsed: {
    url: string;
    headline: string;
    snippet: string;
    relation: NameRelation;
    rest: string;
    candidateName: string;
  }[] = [];
  for (const r of results) {
    const url = profileUrl(r.url);
    if (!url) continue;
    const at = byUrl.get(url);
    if (at !== undefined) {
      // The same profile from another query: keep its extra snippet text as evidence.
      const known = parsed[at]!;
      if (r.snippet && !known.snippet.includes(r.snippet)) {
        known.snippet = `${known.snippet} ${r.snippet}`.trim().slice(0, 600);
      }
      continue;
    }
    byUrl.set(url, parsed.length);
    const { name, rest } = splitHeadline(r.title);
    parsed.push({
      url,
      headline: r.title,
      snippet: r.snippet,
      relation: relationTo(name),
      rest,
      candidateName: name,
    });
  }

  // Every result is kept until here, so a name match from the looser searches cannot be
  // crowded out; then profiles bearing the person's name go first (stable) and the pool is cut.
  const rank: Record<NameRelation, number> = { same: 0, alias: 0, close: 1, different: 2 };
  const ordered = [...parsed].sort((a, b) => rank[a.relation] - rank[b.relation]);
  // Only profiles bearing the typed name are shown: a stranger is never "Is this them?".
  const named = ordered.filter((p) => p.relation !== 'different');
  const pool = named.slice(0, POOL);
  // A profile bearing the person's name that did not fit in the pool was never judged, so
  // it could be the other half of a tie: no recommendation then (the rep picks).
  if (named.length > POOL) incomplete = true;

  const judge = input.decision;
  const markIncomplete = () => {
    incomplete = true;
  };
  const judgeBeforeDeadline = async <T>(run: (signal: AbortSignal) => Promise<T>) => {
    const settled = await settleBefore(async (signal) => run(signal), deadline);
    if (settled.status === 'fulfilled') return settled.value;
    incomplete = true;
    return null;
  };
  const decision: DecisionClient | null =
    peopleSearch && judge
      ? {
          pick: (request) =>
            judgeBeforeDeadline((signal) => judge.pick(request, signal, markIncomplete)),
          yes: (request) =>
            judgeBeforeDeadline((signal) => judge.yes(request, signal, markIncomplete)),
        }
      : judge;

  const candidates = await Promise.all(
    pool.map(async (p): Promise<ProfileCandidate> => {
      const company$ = await companyRelation(
        decision,
        company,
        p.rest,
        p.snippet,
        [...names, p.candidateName],
        altName ? [altName] : [],
        likelyMin,
      );
      const base = classify(p.relation, company$);
      // Only a nudge for ordering: when the company text settles nothing, a headline that
      // fits the picked industry ranks above one that does not. It never makes a "Likely".
      let score = base.score;
      if (base.label === 'ambiguous') {
        const fit = await industryFit(
          decision,
          input.context,
          redactNames(
            `${p.rest}. ${p.snippet}`,
            [...names, p.candidateName],
            altName ? [altName] : [],
          ),
        );
        if (fit !== null) score = Math.min(likelyMin - 0.01, score + 0.25 * fit);
      }
      return { url: p.url, headline: p.headline, snippet: p.snippet, label: base.label, score };
    }),
  );

  candidates.sort((a, b) => b.score - a.score);

  // Ties are judged across the whole pool, not just the five shown.
  const exact = candidates.filter((c) => c.label === 'exact_match' && c.score >= likelyMin);
  // Two strong matches (a big company with two people of that name) is a tie: recommend nothing.
  // A search that was cut off may have held the other half of a tie: no recommendation then.
  const likely =
    !incomplete &&
    exact.length === 1 &&
    candidates.filter((c) => c.label === 'exact_match').length === 1
      ? exact[0]!
      : null;
  return {
    candidates: candidates.slice(0, MAX_CANDIDATES),
    likelyUrl: likely?.url ?? null,
    status: incomplete ? 'partial' : 'complete',
  };
}

// ------------------------------------------------------------ judgement

const PAST_ROLE = /\b(former|formerly|ex-|previously|past|retired|until \d{4})\b/i;

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Blank the given people out of a text (case-insensitive): each full name as a
 * phrase, and each first name on its own. A surname ALONE is left, because it is
 * often part of the company ("Whitlock Homes") and blanking it would destroy the
 * very evidence Jev is asked to judge. PURE; exported for tests.
 */
export function redactNames(
  rawText: string,
  rawNames: string[],
  /** Names whose every word (2+ letters) is blanked, not just the first: a romanisation may be written either way round. */
  everyWord: string[] = [],
): string {
  // Accents are dropped from both sides so "René" and "Rene" are the same person.
  const flat = (t: string) =>
    t.normalize('NFD').replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1');
  const text = flat(rawText);
  const names = rawNames.map(flat);
  // Chinese, Japanese and Thai are written without spaces between words.
  const unspaced = (w: string) =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w);
  // Full names: as typed, and (for unspaced scripts) with the spaces taken out: 王 小明 -> 王小明.
  // "王小明, CPA" -> "王小明": credentials after a comma are not part of the name. Korean is
  // spaced but often written closed up (김 철수 / 김철수), so it gets both forms too.
  const closedUp = (w: string) => unspaced(w) || /\p{Script=Hangul}/u.test(w);
  const phrases = names
    .map((n) => n.split(',')[0]!.replace(/\s+/g, ' ').trim())
    .flatMap((n) => (closedUp(n) ? [n, n.replace(/ /g, '')] : [n]))
    .filter((n) => n.length >= 3 || (n.length >= 2 && closedUp(n)));
  // A name part on its own is blanked only in spaced scripts (first name, with letter
  // boundaries). In unspaced scripts any part can also be part of a company name (王 in
  // 王氏集团, 太郎 in 太郎製作所), and blanking it would destroy the very employer evidence being
  // judged, so only the full name is blanked there. Accepted gap: a lone CJK name part in a
  // snippet can reach Jev (which never sees the full name, emails or phone numbers).
  const firsts = names
    .filter((n) => !unspaced(n))
    .map((n) => normaliseName(n)[0])
    .filter((w): w is string => Boolean(w && w.length >= 2));
  // "Li, Wei" (family name first, a comma) is a name, not a name plus credentials: every word goes.
  // A Thai name is written first name, space, family name, and each part is blanked on its own.
  const CREDENTIAL = new Set(['cpa', 'jr', 'sr', 'md', 'esq', 'ii', 'iii', 'pe']);
  const reversed = names
    .filter((n) => /^[^,\s]{2,40},\s*[^,]{2,40}$/.test(n.trim()) && !unspaced(n.split(',')[0]!))
    .flatMap((n) => n.split(',').flatMap((part) => normaliseName(part)))
    .filter((w) => !CREDENTIAL.has(w));
  const thai = names
    .filter((n) => /\p{Script=Thai}/u.test(n) && /\s/.test(n.trim()))
    .flatMap((n) => n.split(/[\s,]+/));
  const each = [...everyWord.flatMap((n) => normaliseName(flat(n))), ...reversed].filter(
    (w) => w.length >= 2 && !unspaced(w),
  );
  let out = text;
  for (const phrase of [...new Set(phrases)].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRe(phrase), 'giu'), 'PERSON');
  }
  // Thai has no letter boundaries to test, so its name parts are blanked wherever they stand.
  for (const part of new Set(thai.filter((w) => w.length >= 2))) {
    out = out.replace(new RegExp(escapeRe(part), 'giu'), 'PERSON');
  }
  for (const first of new Set([...firsts, ...each])) {
    // Letter boundaries in any script: \b only knows ASCII, so "Мария" would slip through,
    // and "Al" must spare "Alpha".
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{M}])${escapeRe(first)}(?![\\p{L}\\p{M}])`, 'giu'),
      'PERSON',
    );
  }
  return out;
}

async function companyRelation(
  decision: DecisionClient | null,
  company: string | null,
  employerText: string,
  snippet: string,
  names: string[],
  everyWord: string[],
  likelyMin: number,
): Promise<{ relation: CompanyRelation; sameProbability: number | null }> {
  if (!company) return { relation: 'not_stated', sameProbability: null };
  const text = redactNames(`${employerText}. ${snippet}`.trim(), names, everyWord);
  // "Former Director at X" is not "works at X": the strongest signal for a likely
  // match must be a CURRENT employer (found in the labelled test: 1 false match).
  // But "Director at X. Formerly at Y" is a current role at X, so a past-role word no
  // longer blanks the text: Jev is asked about the CURRENT employer, and a match that
  // sits beside past-role words is capped below "Likely" so the rep confirms it.
  const pastRole = PAST_ROLE.test(text);
  if (pastRole && !decision) return { relation: 'not_stated', sameProbability: null };
  if (!decision) {
    // No judge: a plain substring test is the only evidence, and it can only say "same".
    return text.toLowerCase().includes(company.toLowerCase())
      ? { relation: 'same_company', sameProbability: 0.6 }
      : { relation: 'not_stated', sameProbability: null };
  }

  const pick = await decision.pick({
    // The person's name is blanked out here on purpose: Jev judges the employer text only.
    state: `Target company: ${decisionText(company)}. Text from a search result about a person (name removed): <result>${decisionText(text || '(nothing)')}</result>`,
    question:
      RESULT_RULE +
      ' ' +
      'Does the text say the person CURRENTLY works for the target company? Choose same_company only if the current employer named is that company (a past employer does not count); similar_name_different_company if a differently named but similar company is named; different_company if another company is the current employer; not_stated if no current employer is named.',
    options: {
      same_company: 'The current employer named is the target company',
      similar_name_different_company: 'A similarly named but different company is the employer',
      different_company: 'A clearly different company is the current employer',
      not_stated: 'No current employer is named',
    },
  });
  if (!pick) return { relation: 'not_stated', sameProbability: null };
  const relation = (pick.choice === 'other' ? 'not_stated' : pick.choice) as CompanyRelation;
  const p = pick.probabilities['same_company'] ?? null;
  if (pastRole && relation === 'same_company') {
    // Past-role words in the text: a current match still counts, but never as "Likely" alone.
    return { relation, sameProbability: Math.min(p ?? 0.6, (likelyMin - 0.01) / 0.95) };
  }
  return { relation, sameProbability: p };
}

/** Does the (name-free) headline text fit the industry or problems the rep picked? 0 to 1, or null. */
export async function industryFit(
  decision: DecisionClient | null,
  context: LeadContext | undefined,
  text: string,
): Promise<number | null> {
  const niche = context?.niche?.trim();
  const problems = (context?.problems ?? []).filter(Boolean).slice(0, 5);
  if (!decision || (!niche && problems.length === 0) || !text.trim()) return null;
  return decision.yes({
    state: `Industry: ${decisionText(niche || 'not stated')}. Problems raised: ${decisionText(problems.join('; ') || 'none')}. Text from a search result about a person (name removed): <result>${decisionText(text)}</result>`,
    question:
      RESULT_RULE +
      ' ' +
      'Does the text suggest this person works in that industry or in a role that deals with those problems?',
  });
}

function classify(
  name: NameRelation,
  company: { relation: CompanyRelation; sameProbability: number | null },
): { label: ProfileLabel; score: number } {
  const nameOk = name !== 'different';
  const same = company.relation === 'same_company';
  const p = company.sameProbability ?? 0.6;

  if (nameOk && same)
    return {
      label: 'exact_match',
      score: (name === 'same' ? 0.95 : name === 'alias' ? 0.85 : 0.69) * p,
    };
  if (nameOk && company.relation === 'not_stated')
    return { label: 'ambiguous', score: name === 'same' ? 0.4 : 0.3 };
  if (nameOk) return { label: 'namesake', score: 0.1 };
  if (same) return { label: 'colleague', score: 0.05 };
  return { label: 'unrelated', score: 0 };
}
