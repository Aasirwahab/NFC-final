import { firstEmailLinkLines, offerEmailDraft, type FirstEmailLinks } from './first-email';
import type { Offer } from '@/lib/landing/offer';
import { nextQuestion, type Intent } from '@/lib/domain/conversation';
/**
 * The no-tap follow-up draft (spec §19.3).
 *
 * Written for the rep to send BY HAND, over LinkedIn or email, to a prospect who
 * has not opened their card a day after meeting. PURE and deterministic: no model
 * call, so a draft costs nothing and can never invent a claim.
 *
 * The one hard rule: a draft never mentions tracking. No "I saw you opened", no
 * "you haven't looked yet". It simply follows up on the conversation.
 */

export type FollowupChannel = 'linkedin' | 'email' | 'none';

export type FollowupInput = {
  channel: FollowupChannel;
  prospectName: string | null;
  repFullName: string;
  eventName: string | null;
  /** The problem they raised, as the rep recorded it. */
  intent?: Intent;
  problem: string | null;
  businessName: string | null;
  offer?: Pick<Offer, 'headline' | 'price' | 'example'> | null;
  links?: FirstEmailLinks;
};

export function followupChannel(session: {
  linkedin_url: string | null;
  prospect_email: string | null;
}): FollowupChannel {
  if (session.linkedin_url) return 'linkedin';
  if (session.prospect_email) return 'email';
  return 'none';
}

function first(name: string | null): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

/** The problem as it reads mid-sentence in the note; it is recorded about them, the note speaks to them. */
export const problemTopic = (problem: string | null): string | null =>
  problem
    ?.trim()
    .replace(/[.!?]+$/, '')
    .replace(/\btheir\b/gi, 'your')
    .toLowerCase() ?? null;

export function composeFollowupDraft(input: FollowupInput): string {
  const them = first(input.prospectName);
  const me = first(input.repFullName) ?? input.repFullName;
  const hello = them ? `Hi ${them},` : 'Hi,';
  const where = input.eventName ? ` at ${input.eventName.trim()}` : '';
  if (input.intent) {
    const question = nextQuestion[input.intent];
    if (input.channel === 'linkedin')
      return [hello, 'good to meet you' + where + '.', question, me].join(' ');
    return [
      hello,
      '',
      'Good to meet you' + where + '.',
      question,
      '',
      me,
      ...(input.businessName ? [input.businessName.trim()] : []),
    ].join('\n');
  }
  const topic = problemTopic(input.problem);

  if (input.channel === 'linkedin') {
    // Short enough for a connection note.
    return [
      hello,
      // Same line as the greeting, so lower-case after the comma.
      `good to meet you${where}.`,
      topic
        ? `Happy to come back to “${topic}” if it helps.`
        : 'Happy to pick up where we left off whenever suits you.',
      me,
    ].join(' ');
  }

  const lines = [
    hello,
    '',
    `Good to meet you${where}.`,
    topic
      ? `If you'd like to come back to “${topic}”, I'm happy to help.`
      : "I'd be glad to pick up where we left off. Fifteen minutes would be enough.",
    '',
    'Would one day next week work?',
    '',
    me,
  ];
  if (input.businessName) lines.push(input.businessName.trim());
  return lines.join('\n');
}

/** LinkedIn connection notes are capped at 200 characters. */
export const CONNECTION_NOTE_MAX = 200;

/**
 * Fit a draft into a connection note: keep whole sentences when enough survives, otherwise cut at
 * a word boundary and add an ellipsis. Never ends mid-word.
 */
export function fitConnectionNote(text: string, max = CONNECTION_NOTE_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  let kept = '';
  for (const sentence of flat.split(/(?<=[.!?])\s+/)) {
    const next = kept ? `${kept} ${sentence}` : sentence;
    if (next.length > max) break;
    kept = next;
  }
  if (kept.length >= 40) return kept;
  const cut = flat.slice(0, max - 1);
  // The cut fell on a space only if the next character was one; otherwise drop the partial word.
  const whole = flat[max - 1] === ' ' ? cut : cut.slice(0, Math.max(cut.lastIndexOf(' '), 1));
  return `${whole.replace(/[\s,;:.-]+$/, '')}…`;
}

export type ReachDraft = { text: string; subject: string | null };

/**
 * The follow-up text for one channel, from the same composer as the no-tap draft. Chat apps and
 * LinkedIn get the short version (LinkedIn also fitted to 200); email gets the longer one.
 * A call has nothing to prefill. The rep's private note is not an input, so it cannot appear.
 */
export function draftForChannel(
  channel: 'linkedin' | 'whatsapp' | 'email' | 'call' | 'text',
  input: Omit<FollowupInput, 'channel'>,
): ReachDraft | null {
  if (channel === 'call') return null;
  if (channel === 'email') {
    const offerDraft = input.offer ? offerEmailDraft({ ...input, offer: input.offer }) : null;
    const lines =
      input.links &&
      firstEmailLinkLines(input.links)
        .map(({ label, href }) => `${label}: ${href}`)
        .join('\n');
    return {
      text: [offerDraft?.body ?? composeFollowupDraft({ ...input, channel: 'email' }), lines]
        .filter(Boolean)
        .join('\n\n'),
      subject: offerDraft?.subject ?? 'Good to meet you',
    };
  }
  const text = composeFollowupDraft({ ...input, channel: 'linkedin' });
  return { text: channel === 'linkedin' ? fitConnectionNote(text) : text, subject: null };
}
