import { conversation, type Intent } from '@/lib/domain/conversation';
import { legacyTone, PITCH_SAMPLE_MAX, type PitchStyle } from '@/lib/domain/pitch-style';
import { parseBookingUrl } from '@/lib/booking/link';
import { linkedinHref } from '@/lib/domain/linkedin';
import { callToAction, primaryProblem, publicEventName } from '@/lib/domain/pitch';
import { boundedServices } from '@/lib/domain/services';
import type { Research } from './research';
import type { Snapshot } from './snapshot';

/**
 * Step 4: compose the brief the pitch is written from (§14). PURE — no I/O.
 *
 * Everything the pitch model is allowed to know, in one structure. Keeping it
 * explicit is what makes the quality gate possible: "no unsupported claims"
 * means "nothing that is not in the brief", and that is only checkable if the
 * brief is a concrete thing.
 */
export type Brief = {
  revision: number;
  prospect: { firstName: string | null; company: string | null };
  problems: string[];
  primaryProblem: string | null;
  intent?: Intent;
  customProblem: string | null;
  niche: string | null;
  /**
   * The rep's private note. It is NEVER sent to any model, planner or writer (T-101,
   * 2026-12-14: the promise on the form). Only the pure gate reads it, to block a rep's
   * own edit that copies a run of it onto the prospect's page.
   */
  privateNote: string | null;
  /** The rep's style request for this draft. Style only: it never adds a fact or a claim. */
  guidance: string | null;
  rep: {
    firstName: string;
    fullName: string;
    title: string | null;
    bio?: string | null;
    language: 'en-GB' | 'en-US';
  };
  /** How the rep wants their notes to sound. Style and their own words, never new facts. */
  voice: {
    /** What the older prompts understand. */
    tone: 'warm' | 'direct' | 'formal';
    /** The style the rep picked (pitch-v14). */
    style?: PitchStyle;
    /** Their own writing, for the "like me" style only. Shows how they write, proves nothing. */
    sample?: string | null;
    /** One sentence in the rep's own words about what they offer. */
    hook: string | null;
    /** Words and phrases the note must not use. */
    avoid: string[];
  };
  business: {
    name: string | null;
    tagline: string | null;
    services: string[];
    /** Every price the pitch may quote. Anything else is an invented price. */
    pricing: string | null;
    knowledge: string;
  };
  /** Verified public facts about the prospect's company. */
  facts: string[];
  /** Verified public facts about the person. Only the plan step reads them. Filled by a later lookup. */
  personFacts?: string[];
  evidence?: { claim: string; url: string }[];
  identity?: { nameConfirmed: boolean; companyConfirmed: boolean; hasProfile: boolean };
  eventName: string | null;
  eventBrief?: Snapshot['eventBrief'];
  knowledgeTopics?: string[];
  cta: string;
};

const KNOWLEDGE_CAP = 3_000;

function firstName(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

function pricingText(snapshot: Snapshot): string | null {
  const parts: string[] = [];
  for (const entry of snapshot.knowledge) {
    if (entry.topic === 'pricing' && entry.content.trim()) parts.push(entry.content.trim());
  }
  const structured = snapshot.business?.pricing;
  if (structured !== null && structured !== undefined) parts.push(JSON.stringify(structured));
  return parts.length > 0 ? parts.join('\n') : null;
}

function knowledgeText(snapshot: Snapshot): string {
  return snapshot.knowledge
    .filter((entry) => entry.topic !== 'pricing' && entry.content.trim())
    .map((entry) => `${entry.topic}: ${entry.content.trim()}`)
    .join('\n\n')
    .slice(0, KNOWLEDGE_CAP);
}

/** "no jargon, cheap" or one per line, into a short list. */
/**
 * The rep's private note as the gate sees it. The scanned "Job title: X" line is a fact,
 * not the rep's memory, so it is left out: otherwise the echoes-the-note check would
 * reject any pitch that mentions the prospect's role. PURE.
 */
export function privateNoteFrom(memorable: string | null | undefined): string | null {
  // Only a short, title-like line is treated as the scanned fact; anything longer stays private.
  return memorable?.replace(/^Job title: [^\n]{1,80}$/gim, '').trim() || null;
}

export function parseAvoid(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[\n,;]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 12);
}

export function composeBrief(snapshot: Snapshot, research: Research): Brief {
  const { session } = snapshot;
  const mode = conversation(session.custom_problems);
  const repFullName = snapshot.rep?.full_name?.trim() || 'the team';
  const repFirstName = firstName(repFullName) ?? repFullName;

  return {
    revision: session.details_revision,
    prospect: {
      firstName: firstName(session.prospect_name),
      company: session.prospect_company?.trim() || null,
    },
    problems: session.problems.map((p) => p.trim()).filter(Boolean),
    primaryProblem: primaryProblem({
      problems: session.problems,
      customProblems: session.custom_problems,
    }),
    customProblem: session.custom_problems?.trim() || null,
    ...(mode
      ? {
          intent: mode.intent,
          customProblem: mode.topic,
          primaryProblem: mode.topic ?? session.problems[0] ?? null,
        }
      : {}),
    niche: session.niche?.trim() || null,
    privateNote: privateNoteFrom(session.memorable_info),
    guidance: session.pitch_guidance?.trim().slice(0, 200) || null,
    rep: {
      firstName: repFirstName,
      fullName: repFullName,
      title: snapshot.rep?.title ?? null,
      ...(snapshot.rep?.bio ? { bio: snapshot.rep.bio.slice(0, 500) } : {}),
      language: snapshot.rep?.language ?? 'en-GB',
    },
    voice: {
      tone: legacyTone(snapshot.rep?.pitch_tone ?? 'warm'),
      style: snapshot.rep?.pitch_tone ?? 'warm',
      sample: snapshot.rep?.pitch_sample?.trim().slice(0, PITCH_SAMPLE_MAX) || null,
      hook: snapshot.rep?.pitch_hook?.trim() || null,
      avoid: parseAvoid(snapshot.rep?.pitch_avoid),
    },
    business: {
      name: snapshot.business?.company_name?.trim() || null,
      tagline: snapshot.business?.tagline?.trim() || null,
      services: boundedServices(snapshot.business?.services ?? []),
      pricing: pricingText(snapshot),
      knowledge: knowledgeText(snapshot),
    },
    // An unconfirmed guess may be a different company with the same name. Its
    // facts wait for the rep's "yes, that's their site" in the preview; until
    // then the pitch is written from the conversation alone.
    facts: research.domainSource === 'guess' ? [] : research.facts,
    personFacts: [],
    evidence:
      research.domainSource === 'guess'
        ? []
        : (research.evidence ?? []).map(({ claim, url }) => ({ claim, url })),
    identity: {
      nameConfirmed: false,
      companyConfirmed: research.domainSource === 'website' || research.domainSource === 'email',
      hasProfile: false,
    },
    eventName: publicEventName(snapshot.event?.name),
    ...(snapshot.eventBrief ? { eventBrief: snapshot.eventBrief } : {}),
    ...(snapshot.knowledge.length
      ? {
          knowledgeTopics: snapshot.knowledge
            .filter((k) => k.topic !== 'pricing' && k.content.trim())
            .map((k) => k.topic),
        }
      : {}),
    cta: callToAction({
      problems: session.problems,
      customProblems: null, // the closing line names a chosen topic, never typed text
      repName: repFirstName,
      hasBooking: Boolean(parseBookingUrl(snapshot.rep?.booking_url)),
      // Same check as the page, so the pitch never names a LinkedIn button that is not there.
      hasLinkedin: Boolean(linkedinHref(snapshot.rep?.linkedin_url ?? null)),
    }),
  };
}

/**
 * All the text the pitch may legitimately draw on — the "brief" of "not in the brief".
 * The rep's voice sample (voice.hook) is deliberately absent: it shows how they talk and
 * is no evidence for a claim, so a credential found only there is unsupported.
 */
export function briefText(brief: Brief): string {
  return [
    brief.prospect.company,
    brief.problems.join(' '),
    brief.customProblem,
    brief.niche,
    brief.business.name,
    brief.business.tagline,
    brief.business.services.join(' '),
    brief.business.pricing,
    brief.business.knowledge,
    brief.facts.join(' '),
    brief.eventName,
    brief.cta,
  ]
    .filter(Boolean)
    .join(' ');
}
