/**
 * Jev: a fast typed-decision model (TypeSafe "System One", on OpenRouter). It
 * classifies, picks and scores; it never writes, extracts or explains, and it
 * never decides anything about people or money.
 *
 * Rules this module enforces (decisions 2026-09-29, see the vault note
 * INSIGNAR_JEV_LAYER_AND_AI_STANDARD):
 *   - FAIL SAFE: any failure, timeout or odd answer becomes `null`, and the
 *     caller decides what null means (usually: the rep taps).
 *   - The caller sends business-level text only. No emails, phones, LinkedIn
 *     links or private notes: `scrubPersonalFields` cuts out emails and phone numbers.
 *
 * PURE apart from the injected `post`, so it is tested without a network.
 */

import { asciiDigits } from '@/lib/capture/card-fields';

export type DecisionPost = (body: Record<string, unknown>) => Promise<unknown>;

export type DecisionPick<T extends string> = {
  choice: T | 'other';
  confidence: number;
  probabilities: Record<string, number>;
};

export type DecisionClient = {
  /** Probability (0 to 1) that the statement holds, or null when unavailable. */
  yes(input: {
    state: string;
    question: string;
    yes?: string;
    no?: string;
  }): Promise<number | null>;
  /** One choice among the options, or null. */
  pick<T extends string>(input: {
    state: string;
    question: string;
    options: Record<T, string>;
  }): Promise<DecisionPick<T> | null>;
};

// A domain and ending in any script: bücher.de, 例え.日本, xn--p1ai.
const EMAIL = /[^\s@]+@[^\s@]+\.(?:xn--[a-z0-9-]+|[\p{L}\p{M}]{2,})/giu;
const PHONE = /(?:\+|00)?\d[\d\s().-]{5,}\d/g;
const YEAR = /^(?:19|20)\d{2}$/;
const DATE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

/** Is this run of digits a phone number? Seven digits or more, and not years or a date. */
function looksLikePhone(run: string): boolean {
  if ((run.match(/\d/g) ?? []).length < 7) return false;
  const groups = run.split(/[\s.-]+/).filter(Boolean);
  if (groups.every((g) => YEAR.test(g))) return false; // 2019 - 2024
  return !DATE.test(run.trim()); // 2024-01-15, 15.01.2024
}

/**
 * Contact details never go to the decision model. Real search snippets often carry a
 * company's phone number or an email address ("Call +49 89 ..."), so instead of
 * refusing them we cut them out before sending. PURE; exported for tests.
 */
export function scrubPersonalFields(state: string): string {
  // Digits in any script (Arabic-Indic, Devanagari, fullwidth) read as 0-9 first, so a number cannot slip past.
  return asciiDigits(state)
    .replace(EMAIL, '[contact removed]')
    .replace(PHONE, (run) => (looksLikePhone(run) ? '[contact removed]' : run));
}

function asProbability(value: unknown): number | null {
  return typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
}

export function createDecisionClient(
  post: DecisionPost,
  options: { model: string },
): DecisionClient {
  const model = options.model;

  return {
    async yes({ state: rawState, question, yes, no }) {
      const state = scrubPersonalFields(rawState);
      const q: Record<string, unknown> = { type: 'noul', instructions: question };
      if (yes !== undefined || no !== undefined) q.criteria = { true: yes ?? '', false: no ?? '' };
      try {
        const response = (await post({ model, state, questions: { answer: q } })) as {
          answers?: { answer?: { noul?: unknown } };
        };
        return asProbability(response?.answers?.answer?.noul);
      } catch {
        return null;
      }
    },

    async pick({ state: rawState, question, options: opts }) {
      const state = scrubPersonalFields(rawState);
      const criteria: Record<string, string> = { ...opts, other: 'None of the above' };
      try {
        const response = (await post({
          model,
          state,
          questions: { answer: { type: 'choice', instructions: question, criteria } },
        })) as {
          answers?: {
            answer?: { choice?: unknown; confidence?: unknown; probabilities?: unknown };
          };
        };
        const a = response?.answers?.answer;
        const choice = typeof a?.choice === 'string' ? a.choice : null;
        const confidence = asProbability(a?.confidence);
        if (!choice || confidence === null || !Object.hasOwn(criteria, choice)) return null;
        const probabilities: Record<string, number> = {};
        for (const [key, value] of Object.entries(
          (a?.probabilities ?? {}) as Record<string, unknown>,
        )) {
          const p = asProbability(value);
          if (p !== null) probabilities[key] = p;
        }
        return { choice: choice as DecisionPick<never>['choice'], confidence, probabilities };
      } catch {
        return null;
      }
    },
  };
}
