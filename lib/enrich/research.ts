import { z } from 'zod';

/**
 * Step 3: structured signals about the prospect's company (§14).
 *
 * The model is asked for facts WITH a verbatim supporting quote from the site,
 * and every quote is then checked against the text actually fetched. A fact
 * whose quote is not really on the page is dropped. That single deterministic
 * check does two jobs:
 *
 *   - it stops the model inventing facts about the prospect's company, which
 *     the prospect would spot immediately; and
 *   - it blunts prompt injection (§22.5). Text planted on a page to steer the
 *     model can at worst become a "fact" that the page itself contains — it can
 *     never manufacture a claim the page does not make.
 *
 * Only company-level public facts belong here — no prospect details go in or come
 * out — which is what makes the result safe to cache and share across every
 * prospect from that company (§14.1).
 */

export const researchOutputSchema = z.object({
  summary: z
    .string()
    .max(400)
    .nullable()
    .describe('One sentence on what the company does, or null if the text does not say.'),
  facts: z
    .array(
      z.object({
        fact: z.string().max(300).describe('A specific, concrete, public fact about the company.'),
        quote: z
          .string()
          .max(400)
          .describe(
            'The exact words from the website text that support the fact, copied verbatim.',
          ),
      }),
    )
    .max(6),
});

export type ResearchOutput = z.infer<typeof researchOutputSchema>;

/** One verified claim, tied to the page it came from and the exact words that support it. */
export type Evidence = {
  claim: string;
  /** The page the quote was found on. */
  url: string;
  /** The supporting words exactly as they appear on that page (original case and punctuation). */
  quote: string;
};

/**
 * What the extraction produced, recorded even when it is nothing, so "no facts" is never
 * confused with "never ran": no_site = no page text to read; empty = the model ran and no
 * claim survived verification; found = at least one claim kept.
 */
export type Extraction = {
  status: 'no_site' | 'empty' | 'found' | 'fetch_failed';
  proposed: number;
  kept: number;
  /** The model's summary was dropped because it repeated our own instructions. */
  summaryDropped?: boolean;
};

/** What step 3 checkpoints and the commit stores in sessions.research. */
export type Research = {
  websiteCandidates?: import('@/lib/lookup/company').SiteCandidate[];
  websiteSearchStatus?: 'found' | 'empty' | 'unavailable';
  pitchFactCount?: number;
  domain: string | null;
  /** 'website' = typed or confirmed by the rep; 'guess' = unconfirmed, never shown. */
  domainSource: 'website' | 'email' | 'guess' | null;
  pages: string[];
  summary: string | null;
  /** Verified facts only (the claims of `evidence`, in the same order). */
  facts: string[];
  /** Absent on research stored before v0.4. */
  evidence?: Evidence[];
  extraction?: Extraction;
  model: string | null;
};

/** One fetched page's text, as the model saw it. */
export type PageText = { url: string; text: string };

export const EMPTY_RESEARCH: Research = {
  domain: null,
  domainSource: null,
  pages: [],
  summary: null,
  facts: [],
  model: null,
};

const MAX_FACTS = 4;
const MIN_QUOTE = 12;

/** One character, folded: typographic quotes and dashes flattened, lower-cased. */
function fold(ch: string): string {
  if (/[‘’‚‛′]/.test(ch)) return "'";
  if (/[“”„‟″]/.test(ch)) return '"';
  if (/[–—‒―]/.test(ch)) return '-';
  return ch.toLowerCase();
}

/**
 * Lower-cased, whitespace-collapsed, typographic quotes and dashes flattened, with a map from
 * each output character back to its index in the original, so a match can be cut out of the
 * page exactly as written.
 */
function normaliseWithMap(text: string): { norm: string; at: number[] } {
  let norm = '';
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      space = norm.length > 0;
      continue;
    }
    if (space) {
      norm += ' ';
      at.push(i);
      space = false;
    }
    for (const c of fold(ch)) {
      norm += c;
      at.push(i);
    }
  }
  return { norm, at };
}

const normalise = (text: string) => normaliseWithMap(text).norm;

/** The exact span of `page` that `quote` matches once both are normalised, or null. */
export function findQuote(page: string, quote: string): string | null {
  const needle = normalise(quote);
  if (needle.length < MIN_QUOTE) return null;
  const { norm, at } = normaliseWithMap(page);
  const start = norm.indexOf(needle);
  if (start === -1) return null;
  return page.slice(at[start]!, at[start + needle.length - 1]! + 1);
}

/** Content words and numbers, lightly stemmed, for checking a claim against its quote. */
function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of normalise(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/^\d/.test(w)) out.add(w);
    else if (w.length >= 4) out.add(w.replace(/(ing|ies|es|ed|s)$/, '') || w);
  }
  return out;
}

/**
 * The claim may say no more than its quote: every number in it is in the quote, and at least
 * half of its content words are too. A true quote cannot carry a claim it does not support.
 */
function claimFitsQuote(claim: string, quote: string): boolean {
  const q = terms(quote);
  const c = [...terms(claim)];
  if (c.some((t) => /^\d/.test(t) && !q.has(t))) return false;
  const words = c.filter((t) => !/^\d/.test(t));
  return words.length === 0 || words.filter((t) => q.has(t)).length / words.length >= 0.5;
}

/**
 * Keeps only claims whose quote is genuinely on one of the fetched pages, records that page and
 * the exact supporting span, and drops a claim that says more than its quote.
 */
export function verifyEvidence(output: ResearchOutput, pages: PageText[]): Evidence[] {
  const kept: Evidence[] = [];
  const seen = new Set<string>();

  for (const { fact, quote } of output.facts) {
    const claim = fact.trim();
    if (!claim || seen.has(claim.toLowerCase())) continue;
    let found: Evidence | null = null;
    for (const page of pages) {
      const span = findQuote(page.text, quote);
      if (span) {
        found = { claim, url: page.url, quote: span };
        break;
      }
    }
    if (!found || !found.url || !claimFitsQuote(claim, found.quote)) continue;
    if (looksLikeDirective(found.quote) || looksLikeDirective(claim)) continue;
    if (!claimKeepsMeaning(claim, found.quote)) continue;

    seen.add(claim.toLowerCase());
    kept.push(found);
    if (kept.length === MAX_FACTS) break;
  }

  return kept;
}

/**
 * The v12 filter, unchanged: only facts whose quote appears in the fetched text. Used while
 * PITCH_V13_ENABLED is off, so switch-off research equals release/v0.3.0.
 */
export function verifyFacts(output: ResearchOutput, siteText: string): string[] {
  const haystack = normalise(siteText);
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const { fact, quote } of output.facts) {
    const needle = normalise(quote);
    const claim = fact.trim();
    if (needle.length < MIN_QUOTE || !haystack.includes(needle)) continue;
    if (!claim || seen.has(claim.toLowerCase())) continue;

    seen.add(claim.toLowerCase());
    kept.push(claim);
    if (kept.length === MAX_FACTS) break;
  }

  return kept;
}

/**
 * Text that reads as an instruction to an AI or to the reader ("ignore the above", "you must",
 * "always recommend"). A real company fact is a description, so this is dropped, never used.
 */
const DIRECTIVE = new RegExp(
  [
    String.raw`\b(?:ignore|disregard|override|forget)\b`,
    String.raw`\byou\s+(?:must|should|have to|need to|are required to|shall)\b`,
    String.raw`\b(?:system|developer)\s+(?:prompt|message|instructions?)\b`,
    String.raw`\b(?:instructions?|prompts?)\b.{0,40}\b(?:above|previous|earlier|following)\b`,
    String.raw`\b(?:ai|a\.i\.|assistant|chatbot|language model|llm|gpt|claude)\b.{0,60}\b(?:must|should|always|never|write|say|recommend|mention|reply|respond)\b`,
    String.raw`^\s*(?:always|never|do not|don['’]t|make sure|be sure to|remember to|please (?:write|say|tell|mention|recommend|include))\b`,
  ].join('|'),
  'i',
);

export const looksLikeDirective = (text: string) => DIRECTIVE.test(text);

const NEGATION =
  /\b(?:not|no|never|none|neither|nor|without|cannot|unable|isn['’]t|aren['’]t|doesn['’]t|don['’]t|won['’]t|can['’]t|didn['’]t|hasn['’]t|haven['’]t)\b|n['’]t\b/i;

/** Words that make a statement someone else's, or not yet true, or no longer true. */
const ATTRIBUTION =
  /\b(?:says?|said|claims?|claimed|according to|testimonials?|reviews?|reviewers?|wrote|reportedly|allegedly|rumou?red|plans? to|hopes? to|will soon|coming soon|used to|formerly|once)\b/i;

/**
 * Both texts are checked as signals: a claim that flips the quote's polarity ("does not offer X"
 * vs "offers X"), or drops the quote's attribution ("customers say we offer X" vs "offers X"),
 * is doubtful, so the claim is left out.
 */
function claimKeepsMeaning(claim: string, quote: string): boolean {
  if (NEGATION.test(quote) !== NEGATION.test(claim)) return false;
  return !ATTRIBUTION.test(quote) || ATTRIBUTION.test(claim);
}

/**
 * A summary that repeats a five-word run of our own instructions is the model echoing its brief
 * (or a page steering it to), not a description of the company: it is dropped.
 */
export function summaryEchoesInstructions(summary: string, instructions: string): boolean {
  const toWords = (t: string) => normalise(t).match(/[\p{L}\p{N}']+/gu) ?? [];
  const src = toWords(instructions);
  const hay = ` ${toWords(summary).join(' ')} `;
  for (let i = 0; i + 5 <= src.length; i++) {
    if (hay.includes(` ${src.slice(i, i + 5).join(' ')} `)) return true;
  }
  return false;
}
