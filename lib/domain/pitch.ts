/**
 * The template pitch and the call to action (spec §16).
 *
 * This is the `failed` render state — what a prospect sees when enrichment ran out
 * of attempts. It is assembled deterministically from the problem they actually
 * stated, the business profile, and nothing else. The prospect cannot tell
 * anything went wrong, because it is still specific to the problem they raised.
 *
 * PURE. No I/O, no model, no randomness. Two consequences that matter:
 *   - it can be unit-tested, and it is
 *   - it can be rendered when the model provider is down (§24.3), which is the
 *     whole point of having it
 *
 * It must also pass the Phase 4 quality gate (§14.2) — no placeholders, names the
 * right person, references the stated problem, 60-180 words, has a CTA. A
 * fallback that the gate would reject is not a fallback.
 */

export const CONVERSATION_REQUIRED =
  'Add what you talked about or choose a topic to write their pitch.';

export function hasConversation(input: {
  problems: readonly string[] | null;
  custom_problems?: string | null;
}): boolean {
  return Boolean(input.custom_problems?.trim() || input.problems?.some((topic) => topic.trim()));
}

export type PitchInput = {
  prospectName: string | null;
  prospectCompany: string | null;
  problems: string[];
  customProblems: string | null;
  hasTypedConversation?: boolean;
  repName: string;
  businessName: string | null;
  /** From the business profile. Used to say what is actually on offer. */
  services: string[];
  eventName: string | null;
  /** Whether the page shows a booking button. Without one, the pitch must not promise it. */
  hasBooking?: boolean;
};

/** The problem to lead with: the first selected one, else the free text. */
export function primaryProblem(input: {
  problems: string[];
  customProblems: string | null;
}): string | null {
  const selected = input.problems.find((p) => p.trim().length > 0);
  if (selected) return selected.trim();

  const custom = input.customProblems?.trim();
  if (!custom) return null;

  // The rep may have typed several lines or a sentence. Take the first clause,
  // because this ends up mid-sentence in the pitch and in the CTA.
  const firstLine = custom.split(/[\n.;]/)[0]?.trim();
  return firstLine && firstLine.length > 0 ? firstLine : custom;
}

/** Lower-cases a problem for use mid-sentence, unless it starts with an acronym. */
export function midSentence(problem: string): string {
  const firstWord = problem.split(/\s+/)[0] ?? '';
  const isAcronym = firstWord.length > 1 && firstWord === firstWord.toUpperCase();
  return isAcronym ? problem : problem.charAt(0).toLowerCase() + problem.slice(1);
}

/**
 * Problem-specific CTA text (§16, §5). "A 15-minute conversation about maritime compliance
 * automation", never "Book a demo".
 */
export function callToAction(input: {
  problems: string[];
  customProblems: string | null;
  repName: string;
  /** True only when the page shows a booking button; otherwise no booking is invited. */
  hasBooking?: boolean;
  /** Without a booking button, the page's next step: LinkedIn if the rep has it, else saving their details. */
  hasLinkedin?: boolean;
}): string {
  const problem = primaryProblem(input);
  const ask = input.hasBooking
    ? 'Book 15 minutes'
    : input.hasLinkedin
      ? 'Connect on LinkedIn'
      : 'Save my details';
  // The note is in the rep's own voice, so the ask never names them in the third person.
  if (!problem) return `${ask} to talk it through`;

  // Keep it to one line on a phone. A long free-text problem gets trimmed at a
  // word boundary rather than mid-word.
  const subject = midSentence(problem);
  const trimmed =
    subject.length <= 48 ? subject : `${subject.slice(0, 48).replace(/\s+\S*$/, '')}…`;

  return input.hasBooking ? `${ask} on ${trimmed}` : `${ask} to talk about ${trimmed}`;
}

/**
 * The event as a prospect may see it. Leads captured with no event running sit in a
 * bucket the rep sees as "Unsorted"; that is a filing label, never somewhere anyone met.
 */
export function publicEventName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unsorted') return null;
  return trimmed;
}

/** The greeting, which has to work when the rep never captured a name. */
export function greeting(prospectName: string | null): string {
  const name = prospectName?.trim().split(/\s+/)[0];
  return name ? `Hi ${name},` : 'Hi,';
}

/**
 * The deterministic pitch. Roughly 70-130 words depending on how much the rep
 * captured, which sits inside the quality gate's 60-180 window.
 */
export function templatePitch(input: PitchInput): string {
  const problem = primaryProblem(input);
  const company = input.prospectCompany?.trim();
  const where = input.eventName?.trim();

  const sentences: string[] = [];

  sentences.push(
    where ? `It was good to meet you at ${where}.` : `It was good to meet you the other day.`,
  );

  if (problem) {
    sentences.push(
      company
        ? `You mentioned ${midSentence(problem)} at ${company}, and I would like to understand it properly.`
        : `You mentioned ${midSentence(problem)}, and I would like to understand it properly.`,
    );
  } else if (input.hasTypedConversation) {
    sentences.push('I’d like to pick up our conversation and hear more about what we discussed.');
  } else if (company) {
    sentences.push(`I wanted to follow up properly rather than leave you with a card.`);
    sentences.push(`I would like to hear what matters most at ${company} right now.`);
  } else {
    sentences.push(`I wanted to follow up properly rather than leave you with a card.`);
  }

  // Services are stored as labels ("Plant hire automation") but read mid-sentence
  // here, so they take the same lowercasing as the problem.
  const services = input.services.map((s) => s.trim()).filter(Boolean);
  if (services.length > 0) {
    sentences.push(`Our services include ${listPhrase(services.slice(0, 3))}.`);
  } else {
    // No services listed: say nothing about experience rather than invent it.
    sentences.push(`I would rather hear how it affects you than guess.`);
  }

  sentences.push(
    problem
      ? `Let's see how we could help with ${midSentence(problem)}. A short conversation is the quickest way to find out, and I will come with specifics rather than a brochure.`
      : `Let's see how we could help. A short conversation is the quickest way to find out, and I will come with specifics rather than a brochure.`,
  );

  sentences.push(
    input.hasBooking === false
      ? `If it is useful, save my details and get in touch. If not, there is nothing you need to do — ${input.repName}.`
      : `If it is useful, pick a time below. If not, there is nothing you need to do — ${input.repName}.`,
  );

  return sentences.join(' ');
}

/** The services that share a meaningful word with one of the topics, in the rep's order. */
export function matchingServices(services: string[], topics: string[]): string[] {
  const words = (text: string) =>
    new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 3),
    );
  const topicWords = words(topics.join(' '));
  return services
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => [...words(s)].some((w) => topicWords.has(w)));
}

/**
 * The services worth showing next to this prospect's problem: those sharing a
 * meaningful word with it. When none share a word (short terms like "SEO" or "AI" never
 * match), the first three are shown so the prospect still sees what the rep does.
 */
export function relevantServices(services: string[], topics: string[]): string[] {
  const matching = matchingServices(services, topics);
  return (matching.length > 0 ? matching : services.map((s) => s.trim()).filter(Boolean)).slice(
    0,
    3,
  );
}

/** "a, b and c" — the Oxford-comma-free British form the rest of the copy uses. */
function listPhrase(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0]!;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

/** Word count, for the quality gate and for the tests that police this file. */
export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * The note as display paragraphs: a trailing "— Sam" sign-off split off, and one long
 * paragraph broken at a sentence boundary near its middle, so it reads as two short ones.
 * Display only; the stored text is untouched.
 */
export function pitchParagraphs(
  text: string,
  signer: string,
): { body: string[]; signOff: string | null } {
  let body = text.replace(/\r\n?/g, '\n').trim();
  // A last line that is just the rep's name after a dash, like "— Sam" or "- Sam Rivera".
  const sign = /\n[ \t]*([—–-][ \t]+([^\n]{1,40}))$/.exec(body);
  // signer is the rep's full name; the line must be exactly it or its first word.
  const full = signer.trim().toLowerCase().replace(/\s+/g, ' ');
  const name = sign?.[2]!.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const named = sign !== null && full !== '' && (name === full || name === full.split(' ')[0]);
  const signOff = named ? sign[1]!.trim() : null;
  if (named) body = body.slice(0, sign.index).trim();
  let paragraphs = body
    .split(/\n(?:[ \t]*\n)+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 1) {
    const one = paragraphs[0]!;
    const cuts = sentenceEnds(one);
    if (cuts.length >= 3) {
      // Break at the first sentence end that reaches half the text; slice the original.
      const cut = cuts.find((index) => index >= one.length / 2) ?? cuts[cuts.length - 1]!;
      paragraphs = [one.slice(0, cut).trim(), one.slice(cut).trim()];
    }
  }
  return { body: paragraphs, signOff };
}

const ABBREVIATIONS = /\b(?:e\.g|i\.e|etc|Ltd|Inc|Co|Mr|Mrs|Ms|Dr|St|vs|approx|No)\.$/i;

/**
 * Indexes just after a sentence end: . ! or ? then whitespace and a capital, not after
 * an abbreviation or an initial ("J. Smith").
 */
export function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const match of text.matchAll(/[.!?]+["'”’)\]]*(?=\s+["'“‘(]?[A-Z0-9])/g)) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, end - 10), end).replace(/["'”’)\]]+$/, '');
    const initial = /(?:^|[\s(“"])[A-Z]\.$/.test(before) || /(?:[A-Za-z]\.){2,}$/.test(before);
    if (!ABBREVIATIONS.test(before) && !initial) ends.push(end);
  }
  return ends;
}

/** True when the pitch sends the reader "below" to book: stored pitches can outlive the rep's booking link. */
export const promisesBooking = (text: string) =>
  /\b(?:pick|choose|select|grab|find|book)\s+(?:a\s+|your\s+)?(?:good\s+)?(?:time|slot|call|meeting)\b[^.!?\n]{0,30}\bbelow\b|\bbook(?:ing)?\b[^.!?\n]{0,40}\bbelow\b/i.test(
    text,
  );
