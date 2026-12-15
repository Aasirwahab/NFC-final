import { z } from 'zod';
import { mentionsPrivateItem } from './gate';

/**
 * Step 4b: the plan the pitch is written from (pitch-v9). A short, structured read of the
 * conversation, made BEFORE the note. Blind test 2026-12-13: writing a plan first, then the
 * pitch from it, raised "would reply" from 2.0 to 3.3 on the same model.
 *
 * The rep's private note is never sent to the planner or any other model (T-101). The plan
 * sorts the public context: business detail the prospect would expect us to know
 * (usable_context, rephrased) from anything personal (never_mention). The gate refuses a pitch
 * that names a never_mention detail.
 *
 * The plan is stored in sessions.research.plan for the rep to read. The prospect's page
 * never reads it.
 */
export const planSchema = z.object({
  their_real_problem: z
    .string()
    .max(400)
    .describe('The business problem behind what they said, in one sentence.'),
  why_now: z.string().max(300).nullable().describe('A public deadline or trigger, or null.'),
  constraints: z
    .array(z.string().max(200))
    .max(6)
    .describe('Things the solution must respect, e.g. systems they will not replace.'),
  best_service: z
    .string()
    .max(200)
    .describe('Exactly one service from the business list that fits best.'),
  angle: z.string().max(400).describe('How to frame it for this person, given their role.'),
  usable_context: z
    .array(z.string().max(200))
    .max(6)
    .describe('Public business details safe to refer to, rephrased.'),
  never_mention: z
    .array(z.string().max(200))
    .max(10)
    .describe('Anything personal or sensitive about the person.'),
  intent: z.enum(['high', 'medium', 'low', 'unknown']),
  next_step: z.string().max(300).describe('The single most sensible next step.'),
});

export type Plan = z.infer<typeof planSchema>;

/**
 * Reads a stored plan back out of sessions.research (untrusted JSON: it was written by this
 * code, but the column is free-form). Null when absent or malformed.
 */
export function readPlan(research: unknown): Plan | null {
  if (!research || typeof research !== 'object') return null;
  const parsed = planSchema.safeParse((research as { plan?: unknown }).plan);
  return parsed.success ? parsed.data : null;
}

/** Cleans text and, when over `max`, ends it on a whole word with an ellipsis (never mid-word). */
export const clip = (text: string, max: number) => {
  const t = text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max - 1);
  const space = head.lastIndexOf(' ');
  // shortcut: a single word longer than max is cut hard; plan text is prose, so upgrade if that shows up.
  const whole = space > 0 && t[max - 1] !== ' ' ? head.slice(0, space) : head;
  return `${whole.replace(/[\s,;:.\-—]+$/, '')}…`;
};

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/**
 * The writer is told to recommend best_service, so it must be one of the business's own
 * services and not a private detail. Otherwise: the service sharing most words with the
 * problem, or '' (the writer then describes what the business does in one thing).
 */
function pickService(chosen: string, problem: string, services: string[], never: string[]): string {
  const safe = services.filter((s) => !never.some((n) => mentionsPrivateItem(s, n)));
  const want = clip(chosen, 200).toLowerCase();
  const exact = safe.find((s) => clip(s, 200).toLowerCase() === want);
  if (exact) return clip(exact, 200);
  const theirs = words(problem);
  let best = '';
  let top = 0;
  for (const s of safe) {
    let n = 0;
    for (const w of words(s)) if (theirs.has(w)) n++;
    if (n > top) {
      top = n;
      best = s;
    }
  }
  return clip(best, 200);
}

// ------------------------------------------------------------- pitch-v13

/**
 * The v13 plan (plan-v4): what to recall from the conversation, one useful, safe thing to give
 * them in the message, and one easy question. A company fact (by id, "F1".."F4") only when it
 * changes the advice for their stated problem AND the plan says how; otherwise null (the default)
 * and a short reason. Behind PITCH_V13_ENABLED.
 */
export const planV13Schema = z.object({
  conversation_point: z
    .string()
    .max(300)
    .describe('What they said that the note should recall, in one sentence, rephrased.'),
  homework_fact_id: z
    .string()
    .max(4)
    .nullable()
    .describe('The id of ONE company fact that changes the advice, or null.'),
  homework_omitted_reason: z
    .string()
    .max(200)
    .nullable()
    .describe('When homework_fact_id is null: why no fact was used.'),
  fact_changes_advice: z
    .string()
    .max(300)
    .nullable()
    .describe(
      'When a fact id is given: how that fact changes the advice for the problem they stated. Null when no fact.',
    ),
  useful_action: z
    .string()
    .max(300)
    .describe('One concrete, safe thing they can do, useful even if they never buy.'),
  best_service: z
    .string()
    .max(200)
    .describe('Exactly one service from the business list that fits best, or "".'),
  question: z.string().max(160).describe('One short question they can answer in a line.'),
  never_mention: z
    .array(z.string().max(200))
    .max(10)
    .describe('Anything personal or sensitive about the person.'),
});

export type PlanV13 = z.infer<typeof planV13Schema>;

/** Words of four or more letters, lower-cased, for the cheap relevance test below. */
const longWords = (text: string) => new Set(text.toLowerCase().match(/\p{L}{4,}/gu) ?? []);

/**
 * A fact is justified only when the plan's own explanation names both the fact and the stated
 * problem (each shares a word of four or more letters with it). A fact that "shows experience"
 * for a quoting problem fails: this is the s12 fault. Pure; the default is no fact.
 */
export function factJustified(why: string, fact: string, problem: string): boolean {
  const reason = longWords(why);
  const shares = (text: string) => [...longWords(text)].some((w) => reason.has(w));
  return why.trim().length >= 20 && shares(fact) && shares(problem);
}

/** The id the planner sees for each verified company fact: F1, F2, ... */
export const factId = (index: number) => `F${index + 1}`;

/**
 * Run before the writer sees a v13 plan. Same idea as sanitizePlan: every field capped and
 * cleaned, any string naming a never_mention item dropped. The fact id must name one of the
 * brief's own verified facts, and one that does not itself name a private item; otherwise it is
 * cleared with a fixed reason. A fact id with no reason becomes 'not_given'. Pure.
 */
export function sanitizePlanV13(plan: PlanV13, facts: string[], services: string[]): PlanV13 {
  const never = plan.never_mention.map((n) => clip(n, 200)).filter(Boolean);
  const keep = (text: string, max: number) => {
    const t = clip(text, max);
    return never.some((item) => mentionsPrivateItem(t, item)) ? '' : t;
  };
  const wanted = (plan.homework_fact_id ?? '').trim().toUpperCase();
  const index = facts.findIndex((_, i) => factId(i) === wanted);
  const fact = index === -1 ? null : facts[index]!;
  const safeFact = fact !== null && !never.some((item) => mentionsPrivateItem(fact, item));
  const conversation = keep(plan.conversation_point, 300);
  const why = keep(plan.fact_changes_advice ?? '', 300);
  const reason = !wanted
    ? keep(plan.homework_omitted_reason ?? '', 200) || 'not_given'
    : index === -1
      ? 'unknown_fact'
      : !safeFact
        ? 'fact_names_private_detail'
        : !factJustified(why, fact!, conversation)
          ? 'fact_not_justified'
          : null;
  return {
    conversation_point: conversation,
    homework_fact_id: reason === null ? wanted : null,
    homework_omitted_reason: reason,
    fact_changes_advice: reason === null ? why : null,
    useful_action: keep(plan.useful_action, 300),
    best_service: pickService(plan.best_service, conversation, services, never),
    question: keep(plan.question, 160),
    never_mention: never,
  };
}

/** The fact a sanitised v13 plan names, or null. */
export function homeworkFact(plan: Pick<PlanV13, 'homework_fact_id'>, facts: string[]) {
  const i = facts.findIndex((_, n) => factId(n) === plan.homework_fact_id);
  return i === -1 ? null : facts[i]!;
}

/**
 * Run before the writer sees the plan. The planner reads untrusted LinkedIn and website text,
 * so it could copy a sensitive detail into a field the writer is allowed to use. Any such
 * string (it names a never_mention item: the phrase, or two or more of its distinctive words)
 * is dropped, and every field is capped. Pure and deterministic.
 */
export function sanitizePlan(plan: Plan, services: string[]): Plan {
  const never = plan.never_mention.map((n) => clip(n, 200)).filter(Boolean);
  const keep = (text: string, max: number) => {
    const t = clip(text, max);
    return never.some((item) => mentionsPrivateItem(t, item)) ? '' : t;
  };
  const bestService = pickService(plan.best_service, plan.their_real_problem, services, never);
  const keepAll = (items: string[], max: number) => items.map((i) => keep(i, max)).filter(Boolean);
  return {
    ...plan,
    their_real_problem: keep(plan.their_real_problem, 400),
    best_service: bestService,
    why_now: plan.why_now === null ? null : keep(plan.why_now, 300) || null,
    constraints: keepAll(plan.constraints, 160),
    angle: keep(plan.angle, 400),
    usable_context: keepAll(plan.usable_context, 160),
    never_mention: never,
    next_step: keep(plan.next_step, 300),
  };
}

export const matchSchema = z.object({
  prospect_problem: z.string().max(400),
  best_fit: z.string().max(200),
  evidence: z.array(z.string().max(200)).max(6),
  why_now: z.string().max(300).nullable(),
  next_step: z.string().max(300),
});
export const sweetPlanSchema = planSchema.extend({ match: matchSchema });
export type SweetPlan = z.infer<typeof sweetPlanSchema>;

/** Only literal service names and knowledge topics are permitted. */
export function validBestFit(brief: import('./brief').Brief, fit: string): boolean {
  return (
    !!fit.trim() &&
    [...brief.business.services, ...(brief.knowledgeTopics ?? [])].some(
      (item) => item.trim().toLowerCase() === fit.trim().toLowerCase(),
    )
  );
}

export function sanitizeSweetPlan(plan: SweetPlan, brief: import('./brief').Brief): SweetPlan {
  const base = sanitizePlan(plan, brief.business.services);
  const never = base.never_mention;
  const safe = (s: string, max: number) => {
    const value = clip(s, max);
    return never.some((n) => mentionsPrivateItem(value, n)) ? '' : value;
  };
  const facts = [...brief.facts, ...(brief.personFacts ?? [])];
  const evidence = plan.match.evidence
    .filter((e) => {
      const m = /^(F|P)([1-9]\d*)$/i.exec(e.trim());
      const source = m?.[1]?.toUpperCase() === 'F' ? brief.facts : (brief.personFacts ?? []);
      return !!m && !!source[Number(m[2]) - 1] && !!safe(source[Number(m[2]) - 1]!, 200);
    })
    .map((e) => e.trim().toUpperCase());
  const why = safe(plan.match.why_now ?? '', 300);
  return {
    ...base,
    match: {
      prospect_problem: safe(plan.match.prospect_problem, 400),
      best_fit: safe(plan.match.best_fit, 200),
      evidence,
      why_now:
        why && evidence.length && facts.some((f) => f.toLowerCase().includes(why.toLowerCase()))
          ? why
          : null,
      next_step: safe(plan.match.next_step, 300),
    },
  };
}
