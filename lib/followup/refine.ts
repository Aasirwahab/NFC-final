/**
 * Refine: three fixed rewrites of the app's own follow-up draft. Not a chat.
 *
 * What a model sees: the current AI draft, the fixed instruction, the prospect's and rep's first
 * names, and (for Mention) the one approved point. Never the rep's private note, and never text
 * the rep typed: a draft in the rep's own words cannot be refined (the route refuses it).
 *
 * Every revision goes through the same deterministic checks the pitch uses for invented claims
 * and private details, plus the channel's limits. A failure keeps the last passing version.
 */
import { claimFailures, echoesVerbatim, mentionsPrivateItem, NOTE_RUN } from '@/lib/enrich/gate';
import {
  EMAIL_BODY_MAX_WORDS,
  LINKEDIN_NOTE_MAX,
  wordCount,
  type ComposerChannel,
} from './composer';

export const refineKinds = ['shorter', 'friendlier', 'mention'] as const;
export type RefineKind = (typeof refineKinds)[number];

export type RefineInput = {
  kind: RefineKind;
  channel: ComposerChannel;
  /** The current AI draft (origin 'ai'). */
  draft: string;
  prospectFirst: string | null;
  repFirst: string;
  /** The approved point, required for 'mention'. */
  point: string | null;
};

/** Used only by the local checks; never part of a prompt. */
export type PrivateContext = { privateNote: string | null; neverMention: string[] };

const RULES = [
  'You edit a short follow-up message a salesperson will send by hand after meeting someone.',
  'Return only the message text. No quotes, no notes, no subject line.',
  'Keep the greeting and the sign-off name exactly as they are.',
  'Do not add facts, numbers, prices, results, links, email addresses or phone numbers.',
  'Do not say how you know anything about them. Do not mention AI, tracking or that they opened anything.',
  'Keep it in the same language as the draft.',
].join('\n');

function limitLine(channel: ComposerChannel): string {
  if (channel === 'linkedin') return `It must be at most ${LINKEDIN_NOTE_MAX} characters.`;
  if (channel === 'email') return `It must be at most ${EMAIL_BODY_MAX_WORDS} words.`;
  return 'Keep it short enough for a chat message.';
}

export function refinePrompt(input: RefineInput): { instructions: string; prompt: string } {
  const ask =
    input.kind === 'shorter'
      ? 'Make it noticeably shorter. Keep the one question at the end.'
      : input.kind === 'friendlier'
        ? 'Make it warmer and more natural, as one person writing to another. Same length or shorter.'
        : `Work in this one point, naturally, in a single short clause: "${input.point ?? ''}". Keep the rest.`;
  return {
    instructions: `${RULES}\n${limitLine(input.channel)}`,
    prompt: `${ask}\n\nDraft:\n${input.draft}`,
  };
}

const URL_OR_CONTACT = /(https?:\/\/|www\.|\S+@\S+\.\S+|\+?\d[\d\s().-]{6,}\d)/i;

/** Why a revision cannot be used; empty = it passes. */
export function revisionFailures(text: string, input: RefineInput, priv: PrivateContext): string[] {
  const out: string[] = [];
  const body = text.trim();
  if (!body) return ['empty'];
  if (input.channel === 'linkedin' && body.length > LINKEDIN_NOTE_MAX) out.push('too_long');
  if (input.channel === 'email' && wordCount(body) > EMAIL_BODY_MAX_WORDS) out.push('too_long');
  if (input.kind === 'shorter' && wordCount(body) < 8) out.push('too_short');
  if (input.kind === 'shorter' && body.length < Math.max(120, input.draft.trim().length * 0.6))
    out.push('already_short');
  if (input.kind === 'shorter' && body.length >= input.draft.trim().length) out.push('not_shorter');
  // Supported context: the draft itself and the approved point. Nothing else may be claimed.
  const context = `${input.draft}\n${input.point ?? ''}`;
  for (const failure of claimFailures(body, context, null)) out.push(failure.check);
  if (URL_OR_CONTACT.test(body) && !URL_OR_CONTACT.test(input.draft)) out.push('adds_contact');
  // The draft never carries the note, so a run of even 3 note words that the draft does not
  // already have is a leak (the pitch's 5-word run misses a short note).
  const noteRun = { run: 3, wholeIfShort: true, minWords: 1 };
  if (
    priv.privateNote &&
    (echoesVerbatim(body, priv.privateNote, { run: NOTE_RUN }) ||
      (echoesVerbatim(body, priv.privateNote, noteRun) &&
        !echoesVerbatim(input.draft, priv.privateNote, noteRun)))
  )
    out.push('echoes_note');
  if (priv.neverMention.some((item) => mentionsPrivateItem(body, item))) out.push('private_item');
  // The names stay: a rewrite must still greet the right person and sign as the rep.
  if (
    input.prospectFirst &&
    input.draft.includes(input.prospectFirst) &&
    !body.includes(input.prospectFirst)
  )
    out.push('wrong_name');
  if (input.draft.includes(input.repFirst) && !body.includes(input.repFirst))
    out.push('wrong_name');
  if (input.kind === 'mention' && input.point) {
    const key = input.point.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
    if (key.length && !key.some((w) => body.toLowerCase().includes(w))) out.push('point_missing');
  }
  return [...new Set(out)];
}

/** Strips what models add around a message: quotes, a "Here is…" line, trailing spaces. */
export function cleanRevision(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:here(?:'s| is)[^\n]*:\s*\n+)/i, '')
    .replace(/^["“](.*)["”]$/s, '$1')
    .trim();
}

export type RefineResult = { ok: true; text: string } | { ok: false; reason: string };

/** One attempt, checked. `generate` is the only I/O. */
export async function refineDraft(
  input: RefineInput,
  priv: PrivateContext,
  generate: (p: { instructions: string; prompt: string }) => Promise<string>,
): Promise<RefineResult> {
  if (input.kind === 'mention' && !input.point) return { ok: false, reason: 'no_point' };
  let raw: string;
  try {
    raw = await generate(refinePrompt(input));
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  const text = cleanRevision(raw);
  const failures = revisionFailures(text, input, priv);
  return failures.length ? { ok: false, reason: failures.join(',') } : { ok: true, text };
}

/**
 * The offline stand-in for local work and tests (MODEL_CHAT=mock): a fixed, checkable edit so
 * the flow can be exercised without a model.
 */
export function mockRevision({ prompt }: { prompt: string }) {
  const draft = prompt.split('\n\nDraft:\n')[1] ?? '';
  const flat = draft.replace(/\s+/g, ' ').trim();
  if (prompt.startsWith('Make it noticeably shorter')) {
    const sentences = flat.split(/(?<=[.!?])\s+/);
    const question = sentences.findLast((s) => s.endsWith('?'));
    const keep = sentences.filter((s) => s !== question).slice(0, 2);
    const sign = sentences.at(-1) === question ? '' : ` ${sentences.at(-1)}`;
    return [...keep, question].filter(Boolean).join(' ') + sign;
  }
  if (prompt.startsWith('Make it warmer'))
    return flat.replace(/^(Hi [^,]*,)/, '$1 hope the week is going well.');
  const point = prompt.match(/"([^"]*)"/)?.[1] ?? '';
  return flat.replace(/^(Hi [^,]*,)/, `$1 on ${point.toLowerCase()}:`);
}
