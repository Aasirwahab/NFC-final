import { conversation } from '@/lib/domain/conversation';
import { matchingServices } from '@/lib/domain/pitch';

/**
 * The one visual under the note ("the artefact"). PURE: it only arranges words the rep has
 * already published, whole and unchanged. Nothing is generated, shortened, counted or guessed;
 * when the material is not there, or is too long to show in half a phone screen, there is none.
 */
export type Artefact =
  | { kind: 'steps'; steps: string[] }
  | { kind: 'before-after'; before: string; after: string }
  | { kind: 'recap'; topic: string; help: string; proof: string; proofBy: string | null };

export type ArtefactInput = {
  /** The topics the rep chose. Shown. */
  topics: readonly string[];
  /** What the rep typed. Read only to recognise a chat this is wrong for; never shown. */
  typedConversation: string | null;
  /** The rep's own playbook entry for this problem. */
  playbook: { why: string | null; checks: readonly string[] } | null;
  services: readonly string[];
  showcase: {
    items: readonly { title: string | null; takeaway: string | null }[];
    quote: {
      quote: string;
      name: string | null;
      role: string | null;
      company: string | null;
    } | null;
  };
};

const STEP_MAX = 90;
const SIDE_MAX = 90;
const LINE_MAX = 80;
const PROOF_MAX = 140;

/** Only an unrelated conversation rules out the fallback offer. */
const NOT_SALES =
  /\b(?:investors?|investing|investment|fundrais\w*|job (?:seek\w*|search|hunt)|looking for (?:a job|work|a new role)|seeking (?:a job|employment)|personal|friends?|family)\b/i;
const NOT_SALES_LABEL = /^\s*(?:social|job)\s*:/i;

// The artefact can reuse generic published material, so keep its narrower presentation rules.
const NO_ARTEFACT =
  /\b(?:hiring|recruit\w*|vacanc(?:y|ies)|careers?|job (?:offer|opening)|new (?:job|role))\b/i;

export function wrongForSales({
  topics,
  typedConversation,
}: Pick<ArtefactInput, 'topics' | 'typedConversation'>): boolean {
  const intent = conversation(typedConversation)?.intent;
  if (intent === 'investor' || intent === 'networking' || intent === 'introduction') return true;
  return [...topics, typedConversation ?? ''].some(
    (text) => NOT_SALES.test(text) || NOT_SALES_LABEL.test(text),
  );
}

/** Both halves, only when the rep labelled both: "Before: ... After: ...". */
export function beforeAfter(text: string | null | undefined) {
  const match = /^\s*before\s*:\s*([\s\S]+?)\s*\bafter\s*:\s*([\s\S]+?)\s*$/i.exec(text ?? '');
  const before = match?.[1]?.replace(/[\s,;|/→>-]+$/, '');
  const after = match?.[2];
  if (!before || !after || before.length > SIDE_MAX || after.length > SIDE_MAX) return null;
  return { before, after };
}

export function chooseArtefact(input: ArtefactInput): Artefact | null {
  if (
    wrongForSales(input) ||
    [...input.topics, input.typedConversation ?? ''].some((text) => NO_ARTEFACT.test(text))
  )
    return null;
  const { playbook, showcase } = input;

  const steps = [...new Set((playbook?.checks ?? []).map((s) => s.trim()).filter(Boolean))];
  if (steps.length === 3 && steps.every((step) => step.length <= STEP_MAX))
    return { kind: 'steps', steps };

  for (const text of [playbook?.why, ...showcase.items.map((item) => item.takeaway)]) {
    const pair = beforeAfter(text);
    if (pair) return { kind: 'before-after', ...pair };
  }

  const topic = input.topics.find((t) => t.trim())?.trim();
  if (!topic || topic.length > LINE_MAX) return null;
  const services = input.services.map((s) => s.trim()).filter(Boolean);
  // Only a service that is about this topic, or the only thing the rep does.
  const help = matchingServices(services, [topic])[0] ?? (services.length === 1 ? services[0] : '');
  const quote = showcase.quote;
  const worked = showcase.items.find((item) => item.takeaway?.trim());
  const proof = quote?.quote.trim() || worked?.takeaway?.trim();
  if (!help || help.length > LINE_MAX || !proof || proof.length > PROOF_MAX) return null;
  const proofBy = quote?.quote.trim()
    ? [quote.name, quote.role, quote.company].filter(Boolean).join(' · ')
    : worked?.title?.trim();
  return { kind: 'recap', topic, help, proof, proofBy: proofBy || null };
}
