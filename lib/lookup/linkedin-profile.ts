import { profileUrl } from '@/lib/lookup/linkedin';
import type { SearchFn, SearchResult } from '@/lib/search/types';

/**
 * "Who is this LinkedIn link?" One web search for the profile's own address; the title of
 * the result that IS that profile ("Ali Hassan - Chief Financial Officer at Inntelo AI -
 * LinkedIn") gives name, job title and company. Search-result text only: LinkedIn is never
 * loaded. Anything not clearly readable is null: a company is never guessed. PURE apart
 * from the injected search.
 */

export type LinkedInProfile = {
  name: string;
  /** Everything after the name, as written (for the rep to read); null when there is none. */
  headline: string | null;
  title: string | null;
  company: string | null;
};

/** The slug of a LinkedIn /in/ profile link (lower case, decoded); null for anything else. */
export function profileSlug(raw: string): string | null {
  const canonical = profileUrl(raw);
  if (!canonical) return null;
  const slug = canonical.slice('https://www.linkedin.com/in/'.length);
  try {
    return decodeURIComponent(slug).toLowerCase();
  } catch {
    return slug.toLowerCase();
  }
}

/** Words that make a phrase a job title rather than a company (English, plus common German, French, Spanish). */
const TITLE_WORDS =
  /\b(ceo|cfo|coo|cto|cmo|cio|ciso|cpo|chro|chief|founder|co-?founder|owner|president|vice president|vp|svp|evp|director|head|manager|lead|principal|partner|associate|analyst|consultant|advisor|adviser|engineer|developer|architect|designer|officer|executive|specialist|coordinator|administrator|assistant|supervisor|recruiter|accountant|attorney|lawyer|solicitor|professor|lecturer|researcher|scientist|student|intern|trainee|freelance|freelancer|self-employed|retired|entrepreneur|investor|chairman|chair|controller|strategist|representative|rep|agent|broker|surveyor|technician|operator|buyer|planner|producer|editor|writer|journalist|teacher|nurse|doctor|physician|dentist|leiter|leiterin|geschäftsführer|geschäftsführerin|inhaber|berater|beraterin|vertrieb|ingenieur|directeur|directrice|responsable|gérant|ingénieur|conseiller|directora|gerente|jefe|jefa|ingeniero|consultor|fundador)\b/i;

/** "Title at Company" in a few languages; the first one found splits it. */
const AT = /\s(?:at|@|bei|chez)\s/i;

/** Not an employer: nobody works for "Self-employed". */
const NOT_A_COMPANY =
  /^(self[- ]?employed|freelance|freelancer|independent|retired|unemployed|linkedin|student|n\/a|none)$/i;
const PAST =
  /\b(former|formerly|ex|previously|previous|past|retired|until|ehemalig\w*|ancien\w*)\b|\bex-/i;
const STATUS =
  /\b(open to work|looking for|seeking|hiring|available for|job seeker|unemployed|actively|student|studying|aspiring)\b/i;
const PLACE =
  /,|\b(area|greater|region|metropolitan|united (kingdom|states|arab emirates)|county)\b/i;
const BARE_DISCIPLINE = /^(software engineering|business development|sales)$/i;
const CUT = /(\.{3}|…)/;
/** Company endings that make an unspaced non-Latin phrase a company rather than a job title. */
const NON_LATIN_COMPANY =
  /(有限公司|股份有限公司|公司|集团|集團|株式会社|有限会社|주식회사|\(주\)|㈱)$/u;

function clean(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.\-–—|·]+|[\s,;:\-–—|·]+$/g, '')
    .trim();
}

/** A company named by an explicit "Title at Company": only the plainly wrong are refused. */
function company(text: string): string | null {
  if (CUT.test(text)) return null;
  const c = clean(text);
  if (c.length < 2 || c.length > 160 || NOT_A_COMPANY.test(c)) return null;
  if (PAST.test(c) || STATUS.test(c) || PLACE.test(c)) return null;
  return c;
}

/**
 * A company from a bare "Name - X" piece, with nothing around it to confirm it: stricter. A few
 * capitalised words, no job-title words, no place, no status, no past role; unspaced non-Latin
 * text only with a company ending (it may as easily be a job title in that language).
 */
function bareCompany(text: string): string | null {
  const c = company(text);
  if (!c || TITLE_WORDS.test(c) || BARE_DISCIPLINE.test(c)) return null;
  if (/[^\p{Script=Latin}\p{N}\s&.'’+\-/()]/u.test(c)) return NON_LATIN_COMPANY.test(c) ? c : null;
  const words = c.split(' ');
  if (words.length > 4) return null;
  const proper = words.every((w) => /^[\p{Lu}\p{N}&(]/u.test(w) || /^(of|and|the|&|for)$/.test(w));
  return proper ? c : null;
}

function title(text: string): string | null {
  if (CUT.test(text)) return null;
  const t = clean(text);
  return t.length >= 2 && t.length <= 120 ? t : null;
}

/** The name part: credentials after a comma go, Korean "님" goes; null when it is not a plausible name. */
function personName(text: string): string | null {
  const n = clean(text.split(',')[0]!)
    .replace(/(?<=\p{Script=Hangul})\s*님$/u, '')
    .trim();
  if (n.length < 2 || n.length > 80) return null;
  if (!/\p{L}/u.test(n) || /[|@/\\\d]/.test(n)) return null;
  // An exact profile URL can still point at a generic access or missing-page result.
  if (/^(linkedin|linkedin member|sign in|sign up|log in|join linkedin|page not found)$/i.test(n))
    return null;
  return n;
}

/**
 * Reads one result title. Handles "Name - Title at Company - LinkedIn", "Name - Company |
 * LinkedIn", "Name - Title - Company | LinkedIn", a cut-off "...", and Korean "님". A company
 * is taken only from an explicit "Title at Company" or a clear two-part shape; otherwise null.
 */
export function parseProfileTitle(rawTitle: string): LinkedInProfile | null {
  // A cut-off can sit before or after the "| LinkedIn" ending: any "..." means the text is partial.
  const truncated = CUT.test(rawTitle);
  const text = rawTitle
    .replace(/(\.{3}|…)\s*$/, '')
    .replace(/\s*(?:[|·]|[-–—])\s*LinkedIn\s*$/i, '')
    .replace(/(\.{3}|…)\s*$/, '')
    .trim();
  const [first, ...rest] = text.split(/\s+(?:[-–—]|\|)\s+/).map((p) => p.trim());
  // A name cut off by the search engine is not a name.
  if (truncated && rest.length === 0) return null;
  const name = personName(first ?? '');
  if (!name) return null;
  const parts = rest.filter(Boolean);
  const headline = parts.length > 0 ? clean(parts.join(' - ')) : null;
  const result: LinkedInProfile = { name, headline: headline || null, title: null, company: null };
  if (parts.length === 0) return result;

  const head = parts[0]!;
  // A past role says nothing about now: no title, no company.
  if (PAST.test(head)) return result;
  const split = head.split(AT);

  if (split.length >= 2) {
    const [t, ...c] = split;
    result.title = title(t!);
    // Any cut-off in the title means the company may be half-written.
    result.company = truncated ? null : company(c.join(' at '));
    return result;
  }

  // The first piece is the title when it reads as one, unless it was cut.
  if (TITLE_WORDS.test(head)) result.title = truncated && parts.length === 1 ? null : title(head);
  if (truncated) return result;
  if (parts.length === 1) {
    if (!TITLE_WORDS.test(head)) result.company = bareCompany(head);
    return result;
  }
  if (parts.length === 2 && TITLE_WORDS.test(head)) {
    // "Name - Title - Company".
    result.company = bareCompany(parts[1]!);
  }
  return result;
}

/** The profile a search found for this slug: only a result at exactly that /in/ address counts. */
export function profileFromResult(slug: string, results: SearchResult[]): LinkedInProfile | null {
  const want = slug.trim().toLowerCase();
  if (!want) return null;
  for (const r of results) {
    if (profileSlug(r.url) !== want) continue;
    const profile = parseProfileTitle(r.title);
    if (profile) return profile;
  }
  return null;
}

/** One search for the link's own address; null when the link is not a profile or nothing matches. */
export async function lookupLinkedInProfile(input: {
  search: SearchFn;
  url: string;
  signal?: AbortSignal;
  onPartial?: () => void;
}): Promise<LinkedInProfile | null> {
  const slug = profileSlug(input.url);
  if (!slug) return null;
  // The slug came from a URL path: no quotes or line breaks can ride into the query.
  const safe = slug.replace(/["\s]/g, '');
  const results = await input.search(`"linkedin.com/in/${safe}"`, {
    count: 10,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (results.partial) input.onPartial?.();
  return profileFromResult(slug, results);
}
