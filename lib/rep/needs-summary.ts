import { smallTalkReply } from '@/lib/chat/assistant';
import { parseContactFormAnswers } from '@/lib/domain/contact-form';
import { mentionsPrivateItem } from '@/lib/enrich/gate';
import { planV13Schema, readPlan, sweetPlanSchema } from '@/lib/enrich/plan';
import { copyFailure, signalLabels } from '@/lib/landing/signals';
import { z } from 'zod';
import {
  needsSummaryLines,
  needsSummaryMaxLength,
  type NeedsSummaryView,
} from './needs-summary-view';

const lineText = z
  .string()
  .trim()
  .min(1)
  .max(needsSummaryMaxLength)
  .regex(/^[^\p{Cc}]+$/u)
  .regex(/[^\p{Cf}\s]/u);
const editsSchema = z.object({
  version: z.uuid(),
  asked: lineText.optional(),
  worry: lineText.optional(),
  next: lineText.optional(),
});
export const needsSummaryEdit = z.object({
  line: z.enum(needsSummaryLines),
  text: lineText.nullable(),
  revision: z.number().int().min(0).max(2147483647),
  version: z.uuid().nullable(),
});

/** Taps that say something. Opening a link is not asking for anything. */
const askingTaps = ['page_booking_help', 'page_unclear'] as const;
export const needsSummaryTaps = [...askingTaps, 'booking_opened'] as const;

/** Card notes also hold our own words: "Email requested. <best time>" and the failed-copy line. */
const typedNote = (note: string) =>
  note.startsWith('Email requested.') ? '' : note.replace(copyFailure, '');

const neverMentionSchema = z.object({ never_mention: z.array(z.string()) });

function storedPlans(research: unknown) {
  const stored = z
    .object({
      plan: z.unknown().optional(),
      plan_v13: z.unknown().optional(),
      plan_details_revision: z.unknown().optional(),
    })
    .safeParse(research);
  const data = stored.success ? stored.data : null;
  const v13 = planV13Schema.safeParse(data?.plan_v13);
  const sweet = sweetPlanSchema.safeParse(data?.plan);
  const never = [data?.plan, data?.plan_v13].flatMap(
    (plan) => neverMentionSchema.safeParse(plan).data?.never_mention ?? [],
  );
  return {
    base: readPlan(research),
    v13: v13.success ? v13.data : null,
    sweet: sweet.success ? sweet.data : null,
    revision: data?.plan_details_revision,
    never: [...new Set(never)],
  };
}

const clean = (text: string) =>
  text
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim();

function isSafeNeedsSummaryText(text: string, privateItems: string[]): boolean {
  const normalize = (value: string) =>
    clean(value)
      .normalize('NFKD')
      .replace(/[\p{Cf}\p{M}]/gu, '')
      .toLowerCase();
  const candidate = normalize(text);
  const phrase = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const words = ` ${phrase(candidate)} `;
  return !privateItems.some((item) => {
    const hidden = normalize(item);
    const hiddenWords = phrase(hidden);
    return (
      hidden &&
      (mentionsPrivateItem(candidate, hidden) ||
        (hiddenWords ? words.includes(` ${hiddenWords} `) : candidate.includes(hidden)))
    );
  });
}

export function buildNeedsSummary(input: {
  research: unknown;
  revision: number;
  legacyPlanCurrent: boolean;
  edits: unknown;
  privateNote: string | null;
  topics: string[];
  picked: string[] | null;
  form: unknown;
  questions: string[];
  cardNotes: string[];
  taps: string[];
  openRequest: 'call' | 'details' | null;
  booked: boolean;
  hasContact: boolean;
}): NeedsSummaryView {
  const { base, v13, sweet, revision, never } = storedPlans(input.research);
  const privateItems = [...never, ...noteLines(input.privateNote)];
  const safe = (text: string | null | undefined) => {
    const value = clean(text ?? '');
    return value && isSafeNeedsSummaryText(value, privateItems) ? value : '';
  };
  const current = revision === undefined ? input.legacyPlanCurrent : revision === input.revision;
  const topics = input.topics
    .filter((topic) => !input.picked?.includes(topic))
    .map(safe)
    .filter(Boolean);
  const answers = parseContactFormAnswers(input.form).filter(
    ({ label }) => !/^(name|company|job title|email|phone)$/i.test(label.trim()),
  );
  const note = answers.find(({ label }) => /^(note|what would you like from .+\?)$/i.test(label));
  const question = input.questions.find((text) => safe(text) && !smallTalkReply(text, '', null));
  const asked =
    [
      { text: safe(note?.value), source: 'They typed this' },
      { text: safe(question), source: 'They typed this' },
      {
        text: input.cardNotes.map((note) => safe(typedNote(note))).find(Boolean) ?? '',
        source: 'They typed this',
      },
      {
        text: safe(
          input.openRequest === 'call'
            ? 'Asked for a call'
            : input.openRequest
              ? 'Asked for details'
              : '',
        ),
        source: 'They tapped this',
      },
      { text: safe(answers.find(({ value }) => safe(value))?.value), source: 'They shared this' },
      {
        text: safe(input.picked?.map(safe).filter(Boolean).join(' · ')),
        source: 'They tapped this',
      },
      ...input.taps
        .filter((tap) => askingTaps.some((type) => type === tap))
        .map((tap) => ({
          text: safe(signalLabels.get(tap)),
          source: 'They tapped this',
        })),
    ].find(({ text }) => text) ?? null;
  const worry = current ? base?.constraints.map(safe).find(Boolean) : undefined;
  const plannedNext = current
    ? [v13?.question, sweet?.match.next_step, base?.next_step].map(safe).find(Boolean)
    : undefined;
  const bookedOpen = input.taps.includes('booking_opened');
  const fallback = input.openRequest
    ? 'Reply to their request.'
    : input.booked
      ? 'Ask what to cover in the meeting.'
      : bookedOpen
        ? 'Ask if they found a time.'
        : !input.hasContact
          ? 'Ask how to reach them.'
          : topics.length
            ? 'Ask which topic to start with.'
            : 'Ask what they’d like to discuss.';

  const parsed = editsSchema.safeParse(input.edits);
  const edits = parsed.success ? parsed.data : null;
  // The rep's own words on their own private card: always shown as written.
  const askedEdit = edits?.asked;
  const worryEdit = edits?.worry;
  const nextEdit = edits?.next;
  const lines: NeedsSummaryView['lines'] = [];
  const talked = safe(topics.join(' · '));
  if (askedEdit || asked || talked) {
    lines.push({
      id: 'asked',
      label: asked ? 'Asked for' : 'You talked about',
      text: askedEdit || asked?.text || talked,
      source: askedEdit ? 'You wrote this' : (asked?.source ?? 'From your topics'),
      own: askedEdit ? true : undefined,
    });
  }
  if (worryEdit || worry) {
    lines.push({
      id: 'worry',
      label: 'Likely worry',
      text: worryEdit || worry || '',
      source: worryEdit ? 'You wrote this' : 'From the plan',
      own: worryEdit ? true : undefined,
      guess: true,
    });
  }
  const next = nextEdit || plannedNext || safe(fallback);
  if (
    next &&
    (nextEdit ||
      lines.length ||
      plannedNext ||
      (current && (base || v13)) ||
      input.openRequest ||
      input.booked ||
      bookedOpen)
  ) {
    lines.push({
      id: 'next',
      label: 'Ask next',
      text: next,
      source: nextEdit ? 'You wrote this' : plannedNext ? 'From the plan' : 'Suggested',
      own: nextEdit ? true : undefined,
    });
  }
  return {
    lines,
    kept: base || v13 || never.length ? never.length : null,
    version: edits?.version ?? null,
  };
}

const noteLines = (note: string | null) => note?.split(/\r?\n/) ?? [];
