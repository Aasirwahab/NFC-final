import { createHash } from 'node:crypto';
import { firstEmailLinks, firstEmailLinkLines, offerEmailDraft } from '@/lib/followup/first-email';
import { exampleUrl } from '@/lib/rep/offer-fields';
import { linkedinHref } from '@/lib/domain/linkedin';
import {
  greeting,
  pitchParagraphs,
  promisesBooking,
  publicEventName,
  sentenceEnds,
  wordCount,
} from '@/lib/domain/pitch';
import { cardServesPage } from '@/lib/domain/render-state';
import { problemTopic } from '@/lib/followup/draft';
import type { MailMessage } from '@/lib/mailbox/types';
import type { Facts, SendKind } from './types';

/**
 * The words of a follow-up. PURE and without a model: it reuses the pitch that already passed its
 * checks and the topic the rep picked, and says nothing that was not recorded. Never used here:
 * the private note, anything the rep typed in their own words (it was never meant to be sent
 * unread), or whether the person opened their page.
 */

export const BODY_MIN_WORDS = 40;
export const BODY_MAX_WORDS = 80;
export const REP_BODY_MAX = 1500;
export const REP_SUBJECT_MAX = 100;

const firstWord = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] || null;

/** The pitch as single sentences, without the greeting, "good to meet you", sign-off, or anything
 * that only makes sense on the page. */
function pitchSentences(pitch: string, repName: string): string[] {
  return pitchParagraphs(pitch, repName)
    .body.flatMap((paragraph) => {
      const ends = [0, ...sentenceEnds(paragraph), paragraph.length];
      return ends.slice(1).map((end, i) => paragraph.slice(ends[i], end).trim());
    })
    .map((sentence) =>
      sentence.replace(/^(?:hi|hello|hey|dear)\b[^,.!?\n]{0,40},\s*/i, '').replace(/\s+/g, ' '),
    )
    .filter(
      (sentence) =>
        sentence &&
        !/\b(?:good|great|nice|lovely) (?:to meet|meeting) you\b/i.test(sentence) &&
        !/\b(?:below|above|this page|on here|tap)\b/i.test(sentence) &&
        !promisesBooking(sentence),
    );
}

export type Draft = { subject: string; body: string };

/** The part the rep can read and edit: 40 to 80 words. Links, reason and opt-out are added after. */
export function composeDraft(kind: SendKind, f: Facts): Draft {
  const repName = f.rep?.full_name?.trim() || '';
  const event = publicEventName(f.event_name);
  const where = event ? ` at ${event}` : '';
  const topic = problemTopic(f.session.problems?.find((p) => p.trim()) ?? null);
  const hasPage = Boolean(pageCode(f));
  const hello = greeting(f.session.prospect_name);
  const sign = firstWord(repName) ?? '';
  const build = (lines: string[]) => [hello, lines.join(' '), sign].filter(Boolean).join('\n\n');

  if (kind === 'nudge') {
    const lines = [
      `A quick follow-up to my last email, after we met${where}.`,
      topic
        ? `If ${topic} is still on your mind, I'd be glad to pick it up.`
        : "If it would still be useful to talk, I'd be glad to pick it up.",
      'Just reply here and tell me what would help most.',
      "If now isn't the right time, that's fine. I won't send another reminder.",
    ];
    return { subject: 'Following up', body: build(lines) };
  }

  if (f.offer)
    return offerEmailDraft({
      offer: f.offer,
      eventName: f.event_name,
      prospectName: f.session.prospect_name,
      repFullName: repName,
    });

  const open = `Good to meet you${where}.`;
  const close = "Reply here if you'd like to talk it through.";
  const pitch =
    f.session.rep_pitch?.trim() ||
    (f.session.enrichment_status === 'completed' ? f.session.generated_pitch?.trim() : '') ||
    '';
  const middle: string[] = [];
  for (const sentence of pitchSentences(pitch, repName)) {
    // Whole sentences from the start, never a cut one: the first that does not fit ends it.
    if (wordCount(build([open, ...middle, sentence, close])) > BODY_MAX_WORDS) break;
    middle.push(sentence);
  }
  const fill = [
    ...(middle.length
      ? []
      : [
          topic
            ? `If you'd like to come back to “${topic}”, I'm happy to help.`
            : "I'd be glad to pick up where we left off.",
        ]),
    ...(hasPage ? ['I put a short page together for you, so you can read it when it suits.'] : []),
    'If it helps, tell me what matters most to you right now and I will start there.',
    'No rush, and no problem if the timing is wrong.',
  ];
  for (const line of fill) {
    const needed = !middle.length || wordCount(build([open, ...middle, close])) < BODY_MIN_WORDS;
    if (needed && wordCount(build([open, ...middle, line, close])) <= BODY_MAX_WORDS)
      middle.push(line);
  }
  return {
    subject: event ? `Good to meet you at ${event}`.slice(0, 100) : 'Good to meet you',
    body: build([open, ...middle, close]),
  };
}

/** The card code of a page the prospect can really open, or null. */
function pageCode(f: Facts): string | null {
  return f.card && cardServesPage(f.card) && f.card.status !== 'voided' ? f.card.code : null;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/**
 * What a stored text was written for: who (name and address), then the words. When the "who" part
 * moves, even the rep's own edited words are out of date; when only the words part moves, they stay.
 */
export const recipientKey = (name: string | null, to: string) =>
  sha(JSON.stringify([name?.trim().normalize('NFC') ?? '', to.toLowerCase()]));

export function sourceKey(f: Facts, to: string, draft: Draft): string {
  const who = recipientKey(f.session.prospect_name, to);
  const words = sha(
    JSON.stringify([
      draft.subject,
      draft.body,
      pageCode(f),
      f.rep?.booking_url,
      f.rep?.linkedin_url,
      f.rep?.full_name,
      f.rep?.title,
      f.business_name,
      f.event_name,
      f.mailbox?.address,
      f.mailbox?.provider,
    ]),
  );
  return `${who}.${words}`;
}
export const sameRecipient = (a: string | null, b: string) => a?.split('.')[0] === b.split('.')[0];

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type Links = { page: string | null; booking: string | null; linkedin: string | null };

export function messageLinks(f: Facts, appUrl: string): Links {
  const code = pageCode(f);
  return {
    ...firstEmailLinks(appUrl, code, f.rep?.booking_url),
    linkedin: linkedinHref(f.rep?.linkedin_url ?? null),
  };
}

/** Everything under the rep's words: the links, who is writing, why, and the way out. */
export function messageFooter(f: Facts, links: Links, optOutUrl: string) {
  const event = publicEventName(f.event_name);
  return {
    links: [
      ...firstEmailLinkLines(links),
      ...(links.linkedin ? [{ label: 'Connect on LinkedIn', href: links.linkedin }] : []),
    ],
    who: [f.rep?.full_name, f.rep?.title, f.business_name]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' · '),
    why: `You're getting this because we met${event ? ` at ${event}` : ''}.`,
    out: { label: "Don't email me again", href: optOutUrl },
  };
}

export function renderMessage(input: {
  facts: Facts;
  draft: Draft;
  to: string;
  appUrl: string;
  optOutToken: string;
  /** The send's own key: one message, one Message-ID, however often it is built. */
  idempotencyKey: string;
  replyToMessageId?: string | null;
}): MailMessage {
  const { facts, draft, appUrl, optOutToken } = input;
  const from = facts.mailbox!.address;
  const optOutUrl = new URL(`/u/${optOutToken}`, appUrl).toString();
  const oneClick = new URL(`/api/autopilot/unsubscribe/${optOutToken}`, appUrl).toString();
  const footer = messageFooter(facts, messageLinks(facts, appUrl), optOutUrl);

  const text = [
    draft.body,
    footer.links.map(({ label, href }) => `${label}: ${href}`).join('\n'),
    ['--', footer.who, footer.why, `${footer.out.label}: ${footer.out.href}`]
      .filter(Boolean)
      .join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
  const link = ({ label, href }: { label: string; href: string }) =>
    `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
  // No picture, no pixel, no redirecting links: opens are not tracked.
  const html = [
    ...draft.body.split(/\n{2,}/).map((p) => {
      const lines = p
        .trim()
        .split('\n')
        .map((line) => {
          const example = line.startsWith('Example: ') && exampleUrl(line.slice(9));
          return example && example === facts.offer?.example
            ? link({ label: 'Example', href: example })
            : escapeHtml(line);
        });
      return `<p>${lines.join('<br>')}</p>`;
    }),
    ...(footer.links.length ? [`<p>${footer.links.map(link).join('<br>')}</p>`] : []),
    `<p style="color:#666;font-size:13px">${[footer.who, footer.why].filter(Boolean).map(escapeHtml).join('<br>')}<br>${link(footer.out)}</p>`,
  ].join('\n');

  const domain = from.split('@')[1] ?? 'localhost';
  return {
    from: { name: facts.rep?.full_name?.trim() || '', address: from },
    to: input.to,
    subject: draft.subject,
    text,
    html,
    messageId: `<${input.idempotencyKey}@${domain}>`,
    inReplyTo: input.replyToMessageId ? `<${input.replyToMessageId}@${domain}>` : null,
    headers: {
      'List-Unsubscribe': `<${oneClick}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
