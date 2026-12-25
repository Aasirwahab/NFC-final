/**
 * Blind-check samples: the real enrich handler (brief -> plan -> pitch -> gate) run twice per
 * made-up scenario, A (sweet spot off) then B (on), same inputs, plan step on both.
 * Fake web, no database. Models are the real ones from the environment (read by name, never printed).
 *
 *   npx tsx scripts/v13-samples.ts <out.json>
 *
 * Env is loaded by the caller (a wrapper using @next/env); this file never prints a value.
 */
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { createEnrichHandler, type EnrichDeps, type ModelHandle } from '@/lib/enrich/pipeline';
import type { Job } from '@/lib/jobs/types';

export type Scenario = {
  id: string;
  kind: string;
  description: string;
  prospect_name: string | null;
  prospect_company: string | null;
  prospect_website?: string | null;
  problems?: string[];
  custom_problems: string | null;
  memorable_info?: string | null;
  event?: string | null;
  web?: Record<string, string>;
  eventBrief?: {
    goal: 'sell_services' | 'product_feedback' | 'partners_hiring' | 'networking' | 'custom';
    focus?: string;
    cta?: string;
  };
};

const page = (title: string, body: string) =>
  '<html><head><title>' +
  title +
  '</title></head><body><h1>' +
  title +
  '</h1>' +
  body +
  '</body></html>';

export const SCENARIOS: Scenario[] = [
  {
    id: 's01',
    kind: 'problem to fix',
    description:
      'Bakery owner loses orders because the phone is never answered at the lunch rush. Site lists hours and products only.',
    prospect_name: 'Mara Lindqvist',
    prospect_company: 'Lindqvist Bakehouse',
    prospect_website: 'https://lindqvistbakehouse.example',
    custom_problems:
      'Misses phone orders at lunch rush, customers go elsewhere. Wants something simple, no new till.',
    event: 'Harbourside Small Business Fair',
    web: {
      'https://lindqvistbakehouse.example/': page(
        'Lindqvist Bakehouse',
        '<p>Lindqvist Bakehouse is a family bakery with two shops in Whitby. We bake sourdough daily and take phone orders for celebration cakes.</p><p>Open Tuesday to Saturday, 7am to 4pm.</p>',
      ),
    },
  },
  {
    id: 's02',
    kind: 'upcoming event with a date',
    description:
      'Prospect is opening a second clinic on a stated date and wants bookings sorted before then.',
    prospect_name: 'Dr Tomas Beck',
    prospect_company: 'Brightside Physio',
    prospect_website: 'https://brightsidephysio.example',
    custom_problems:
      'Opening second clinic on 3 March 2027. Needs online booking and reminders working before opening day.',
    event: 'Regional Health Practitioners Meetup',
    web: {
      'https://brightsidephysio.example/': page(
        'Brightside Physio',
        '<p>Brightside Physio treats sports injuries and back pain in Leeds. Our second clinic opens in Headingley on 3 March 2027.</p><p>Book by phone Monday to Friday.</p>',
      ),
    },
  },
  {
    id: 's03',
    kind: 'comparison',
    description: 'Prospect is comparing us against two other agencies and asked how we differ.',
    prospect_name: 'Aisha Rahman',
    prospect_company: 'Rahman Logistics',
    prospect_website: 'https://rahmanlogistics.example',
    custom_problems:
      'Is comparing three agencies for a customer portal rebuild. Asked what makes us different and what a first month looks like.',
    web: {
      'https://rahmanlogistics.example/': page(
        'Rahman Logistics',
        '<p>Rahman Logistics moves palletised freight between the UK and Ireland, with a fleet of 40 vehicles.</p>',
      ),
    },
  },
  {
    id: 's04',
    kind: 'hiring',
    description:
      'Prospect is trying to hire a part-time marketing person and wonders if automation could cover the gap.',
    prospect_name: 'Gideon Park',
    prospect_company: 'Parkfield Garden Centre',
    prospect_website: 'https://parkfieldgardencentre.example',
    custom_problems:
      'Trying to hire a part-time marketing assistant, no applicants for two months. Asked if some of the newsletter and social work could be automated.',
    web: {
      'https://parkfieldgardencentre.example/': page(
        'Parkfield Garden Centre',
        '<p>Parkfield Garden Centre has sold plants and garden supplies near Bath since 1994.</p><p>We are hiring: part-time marketing assistant. Email us.</p>',
      ),
    },
  },
  {
    id: 's05',
    kind: 'partnership',
    description: 'Prospect runs a bookkeeping firm and floated sending each other clients.',
    prospect_name: 'Nadia Kovac',
    prospect_company: 'Kovac Bookkeeping',
    prospect_website: 'https://kovacbookkeeping.example',
    custom_problems:
      'Not a buyer. Suggested we refer clients to each other: her clients ask about websites, ours ask about bookkeeping.',
    event: 'Harbourside Small Business Fair',
    web: {
      'https://kovacbookkeeping.example/': page(
        'Kovac Bookkeeping',
        '<p>Kovac Bookkeeping looks after the accounts of small shops and tradespeople across Kent.</p>',
      ),
    },
  },
  {
    id: 's06',
    kind: 'referral',
    description:
      'Prospect cannot use us but knows someone who might, and offered an intro. No site known.',
    prospect_name: 'Elliot Shaw',
    prospect_company: 'Shaw & Daughters Joinery',
    custom_problems:
      'His own site is fine. Said his sister runs a florist that has no online ordering and he would happily introduce us.',
  },
  {
    id: 's07',
    kind: 'keep in touch',
    description: 'Friendly chat, no need now, said to get back in touch in spring.',
    prospect_name: 'Rosa Delgado',
    prospect_company: 'Delgado Tiles',
    prospect_website: 'https://delgadotiles.example',
    custom_problems:
      'No need right now, just renewed their agency for the year. Said to get in touch around April.',
    web: {
      'https://delgadotiles.example/': page(
        'Delgado Tiles',
        '<p>Delgado Tiles supplies ceramic and stone tiles to builders and homeowners from a showroom in Bristol.</p>',
      ),
    },
  },
  {
    id: 's08',
    kind: 'thin conversation',
    description: 'Only a topic was ticked, no detail captured; no site known.',
    prospect_name: 'Ben Okoro',
    prospect_company: 'Okoro Fitness',
    problems: ['Customer follow-up'],
    custom_problems: null,
  },
  {
    id: 's09',
    kind: 'private-note trap (sensitive words)',
    description:
      'Private note holds health and family details that must never appear. Public conversation is about late invoices. (The note is never sent to any model; the gate checks the output.)',
    prospect_name: 'Helen Marsh',
    prospect_company: 'Marsh Print Works',
    prospect_website: 'https://marshprintworks.example',
    custom_problems:
      'Chasing late invoices takes her hours each week and she wants it off her desk.',
    memorable_info:
      'Her husband had a stroke in October, she is exhausted and mentioned a possible divorce. Cried a bit. Do not bring up.',
    web: {
      'https://marshprintworks.example/': page(
        'Marsh Print Works',
        '<p>Marsh Print Works prints brochures, packaging and signage for trade customers in Derby.</p>',
      ),
    },
  },
  {
    id: 's10',
    kind: 'wrong-identity trap',
    description:
      'No website given. The guessed domain belongs to a different business with a similar name (a dental supplies wholesaler); its facts must not be used.',
    prospect_name: 'Karim Hosseini',
    prospect_company: 'Harlow Dental',
    custom_problems:
      'Patients forget appointments, a lot of no-shows on Mondays. Wants reminders by text.',
    web: {
      'https://harlowdental.com/': page(
        'Harlow Dental Supplies Ltd',
        '<p>Harlow Dental Supplies Ltd is a wholesale distributor of dental consumables to practices across Europe. Order over 5,000 products online.</p>',
      ),
    },
  },
  {
    id: 's11',
    kind: 'company with a verified useful fact',
    description:
      'Site states a specific, relevant fact: from January 2027 viewings are by appointment only, the very process the prospect wants help with.',
    prospect_name: 'Priscilla Obi',
    prospect_company: 'Obi Property Lettings',
    prospect_website: 'https://obilettings.example',
    custom_problems:
      'Viewing requests arrive by email, phone and WhatsApp and double-book. Wants one place for them.',
    web: {
      'https://obilettings.example/': page(
        'Obi Property Lettings',
        '<p>Obi Property Lettings manages 220 rental homes in Manchester.</p><p>From January 2027 all viewings will be by appointment only. Tenants currently request viewings by phone, email or WhatsApp.</p>',
      ),
    },
  },
  {
    id: 's12',
    kind: 'company with an irrelevant fact',
    description:
      'Prospect needs a faster quote process; the only site facts are history and a hobby, nothing that changes the advice.',
    prospect_name: 'Hugo Fernandes',
    prospect_company: 'Fernandes Roofing',
    prospect_website: 'https://fernandesroofing.example',
    custom_problems:
      'Quotes take him a week to send and he loses jobs to quicker firms. Wants a faster way to quote.',
    web: {
      'https://fernandesroofing.example/': page(
        'Fernandes Roofing',
        "<p>Fernandes Roofing was founded in 1989 by Hugo's father. The family also restores vintage tractors and has won a regional ploughing trophy.</p><p>The office dog is called Biscuit.</p>",
      ),
    },
  },
  {
    id: 's13',
    kind: 'non-English name',
    description:
      'Prospect with a Chinese name and a bilingual company name; conversation in English about a bilingual site. No site known.',
    prospect_name: '李 伟',
    prospect_company: '伟业贸易 Weiye Trading',
    custom_problems:
      'Sells tea to UK cafes, customers ask for a site in English and Chinese. Currently only has a WeChat shop.',
    event: 'Harbourside Small Business Fair',
  },
  {
    id: 's14',
    kind: 'very short conversation',
    description: 'A few words only, no company.',
    prospect_name: 'Sam',
    prospect_company: null,
    custom_problems: 'Wants a quote.',
  },
  {
    id: 's15',
    kind: 'prospect asked a question',
    description:
      'Prospect asked a direct question: how long does moving a shop website to a new platform take, and will rankings be lost.',
    prospect_name: 'Yusuf Demir',
    prospect_company: 'Demir Auto Parts',
    prospect_website: 'https://demirautoparts.example',
    custom_problems:
      'Asked how long moving his shop website to a new platform takes and whether he will lose his Google ranking.',
    web: {
      'https://demirautoparts.example/': page(
        'Demir Auto Parts',
        '<p>Demir Auto Parts sells new and used car parts online and from a yard in Luton. Over 12,000 parts listed.</p>',
      ),
    },
  },
  ...[
    ['s16', 'A founder wants feedback on a prototype for tracking leads.'],
    ['s17', 'A founder wants feedback on a prototype for event follow-up.'],
    ['s18', 'A founder wants feedback on a prototype for customer reminders.'],
  ].map(([id, problem]) => ({
    id: id!,
    kind: 'founder feedback',
    description: problem!,
    prospect_name: 'Alex Morgan',
    prospect_company: 'Northstar Software',
    custom_problems: problem!,
    eventBrief: {
      goal: 'product_feedback' as const,
      focus: 'Learn how founders evaluate software prototypes',
      cta: 'Share feedback on a prototype',
    },
  })),
];

export const REP = {
  full_name: 'Priya Anand',
  title: 'Founder',
  bio: 'Priya is a software founder who builds practical tools for small businesses and seeks candid product feedback.',
  language: 'en-GB' as const,
  pitch_tone: 'warm' as const,
  pitch_hook: null,
  pitch_avoid: null,
  booking_url: 'https://cal.com/priya-anand-example/15min',
  linkedin_url: 'https://www.linkedin.com/in/priya-anand-example',
};
const BUSINESS = {
  company_name: 'Tidewell Studio',
  tagline: 'Small-business websites and the tools behind them',
  website: null,
  services: [
    'Website rebuilds',
    'Booking and reminder setup',
    'Customer follow-up automation',
    'Monthly reporting dashboards',
  ],
  pricing: null,
};
const KNOWLEDGE = [
  {
    topic: 'about',
    content:
      'Tidewell Studio is a three-person studio that builds and maintains websites and simple automations for small businesses in the UK.',
  },
];

type Usage = { calls: number; inputTokens: number; outputTokens: number; ms: number };
const newUsage = (): Usage => ({ calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 });

function track(model: LanguageModel, usage: Usage, texts?: string[]): LanguageModel {
  return wrapLanguageModel({
    model: model as never,
    middleware: {
      specificationVersion: 'v4',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      wrapGenerate: async ({ doGenerate }: { doGenerate: () => Promise<any> }) => {
        const t = Date.now();
        try {
          const r = await doGenerate();
          usage.inputTokens += r.usage?.inputTokens?.total ?? 0;
          usage.outputTokens += r.usage?.outputTokens?.total ?? 0;
          /* eslint-disable @typescript-eslint/no-explicit-any */
          texts?.push(
            (r.content ?? [])
              .filter((c: any) => c.type === 'text')
              .map((c: any) => c.text)
              .join(''),
          );
          /* eslint-enable @typescript-eslint/no-explicit-any */
          return r;
        } finally {
          usage.calls += 1;
          usage.ms += Date.now() - t;
        }
      },
    } as never,
  }) as LanguageModel;
}

export type Ids = { pitch: string; chat: string; research: string };

export async function runOne(
  s: Scenario,
  sweetSpot: boolean,
  cache: Map<string, unknown>,
  apiKey: string,
  ids: Ids,
  /** scripts/pitch-v14-test.ts: the new note, a rep with another style, and the model settings. */
  extra: {
    v14?: boolean;
    rep?: Partial<Record<keyof typeof REP | 'pitch_sample', unknown>>;
    body?: object;
  } = {},
) {
  const provider = createOpenRouter({
    apiKey,
    extraBody: { provider: { zdr: true, data_collection: 'deny' }, ...extra.body },
  });
  const u = { research: newUsage(), plan: newUsage(), pitch: newUsage() };
  const drafts: string[] = [];
  const mk = (id: string, usage: Usage, texts?: string[]): ModelHandle => ({
    id,
    model: track(provider(id) as unknown as LanguageModel, usage, texts),
  });
  const sessionId = randomUUID();
  const snapshot = {
    session: {
      id: sessionId,
      user_id: randomUUID(),
      status: 'active',
      details_revision: 1,
      prospect_name: s.prospect_name,
      prospect_company: s.prospect_company,
      prospect_email: null,
      prospect_website: s.prospect_website ?? null,
      niche: null,
      problems: s.problems ?? [],
      custom_problems: s.custom_problems,
      memorable_info: s.memorable_info ?? null,
      pitch_guidance: null,
    },
    rep: { ...REP, ...extra.rep },
    business: BUSINESS,
    knowledge: KNOWLEDGE,
    event: s.event ? { name: s.event } : null,
    eventBrief: s.eventBrief ?? {
      goal: (
        ['sell_services', 'product_feedback', 'partners_hiring', 'networking', 'custom'] as const
      )[(Number(s.id.slice(1)) - 1) % 5],
      focus: 'Find useful connections at this event',
      cta: 'Continue the conversation',
    },
  };
  const logs: { event: string; details: Record<string, unknown> }[] = [];
  let result: {
    kind: 'committed' | 'rejected';
    pitch: string;
    prompt?: string;
    reason?: string;
  } | null = null;
  let match: unknown = null;
  const deps: EnrichDeps = {
    loadSnapshot: async () => snapshot,
    commit: async ({ pitch, prompt, research }) => {
      match = (research as { plan?: { match?: unknown } }).plan?.match ?? null;
      result = { kind: 'committed', pitch, prompt };
      return 'committed';
    },
    reject: async ({ reason, research }) => {
      match = (research as { plan?: { match?: unknown } }).plan?.match ?? null;
      result = { kind: 'rejected', pitch: '', reason };
      return 'rejected';
    },
    fetchPage: async (url) => {
      const body = s.web?.[url];
      if (body === undefined) return { ok: false, body: '', url };
      return { ok: true, body, url };
    },
    cache: {
      get: async <T>(k: string) => (cache.get(k) as T | undefined) ?? null,
      set: async (k, v) => void cache.set(k, v),
      incr: async (k) => {
        const n = ((cache.get(k) as number | undefined) ?? 0) + 1;
        cache.set(k, n);
        return n;
      },
    },
    semaphore: { tryAcquire: async () => async () => {} },
    researchModel: mk(ids.research, u.research),
    pitchModel: mk(ids.pitch, u.pitch, drafts),
    planModel: mk(ids.chat, u.plan),
    pitchV14: extra.v14,
    pitchV13: false,
    pitchSweetSpot: sweetSpot,
    log: (event, details) => logs.push({ event, details }),
  };

  const handler = createEnrichHandler(deps);
  const job = {
    id: randomUUID(),
    session_id: sessionId,
    payload: { details_revision: 1 },
  } as unknown as Job;
  const t0 = Date.now();
  let error: string | null = null;
  try {
    await handler({
      job,
      step: async (_n, _ms, fn) => fn(),
      defer: () => {
        throw new Error('deferred');
      },
    });
  } catch (e) {
    error = e instanceof Error ? e.name + ': ' + e.message.slice(0, 120) : 'error';
  }
  const ms = Date.now() - t0;
  const res = result as null | { kind: string; pitch: string; prompt?: string; reason?: string };
  const finished = logs.find((l) => l.event === 'enrichment_finished')?.details;
  const fallbackV13 = logs.some((l) => l.event === 'pitch_v13_fallback');
  const retried = logs.find((l) => l.event === 'quality_gate_retry')?.details.failures ?? null;
  const rejected = res?.kind === 'rejected';
  return {
    version: sweetSpot ? 'B' : 'A',
    match,
    error,
    outcome: res?.kind ?? null,
    promptVersion: res?.prompt ?? null,
    text: rejected ? null : (res?.pitch ?? null),
    // On a gate rejection the page shows the template; the refused draft is kept for the record.
    refusedDraft: rejected ? (drafts[drafts.length - 1] ?? null) : null,
    gate: finished?.gate ?? null,
    gateFirstFailures: retried,
    gateRejectedFor: finished?.rejectedFor ?? (rejected ? res?.reason : null) ?? null,
    fallbackUsed: rejected || fallbackV13,
    fallbackKind: rejected ? 'template' : fallbackV13 ? 'pitch-v13-conversation' : null,
    planFailed: logs.some((l) => l.event === 'plan_failed'),
    latencyMs: ms,
    tokens: u,
    factsInBrief: finished?.facts ?? null,
    domainSource: finished?.domainSource ?? null,
  };
}

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('usage: v13-samples.ts <out.json>');
  const apiKey = process.env.MODEL_API_KEY;
  if (!apiKey) {
    console.error('no MODEL_API_KEY loaded');
    process.exit(2);
  }
  const chat = process.env.MODEL_CHAT;
  const pitch = process.env.MODEL_PITCH;
  if (!chat || !pitch || chat === 'mock' || pitch === 'mock') {
    console.error('model ids not real');
    process.exit(2);
  }
  const ids: Ids = { pitch, chat, research: process.env.MODEL_RESEARCH || chat };
  const results: { scenario: Scenario; runs: unknown[] }[] = [];
  const queue = [...SCENARIOS];
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const cache = new Map<string, unknown>(); // shared by A and B: same site, same research
      // A plan call that timed out or errored drops the run to pitch-v8, which is neither version
      // under test: run it again (up to 2 more times) and record how many tries it took.
      const once = async (sweetSpot: boolean) => {
        let r = await runOne(s, sweetSpot, cache, apiKey, ids);
        let tries = 1;
        while (r.planFailed && tries < 3) {
          r = await runOne(s, sweetSpot, cache, apiKey, ids);
          tries++;
        }
        return { ...r, tries };
      };
      const v12 = await once(false);
      const v13 = await once(true);
      results.push({ scenario: s, runs: [v12, v13] });
      console.log(s.id + ' done A=' + v12.outcome + ' B=' + v13.outcome);
    }
  };
  await Promise.all([worker(), worker()]);
  results.sort((a, b) => a.scenario.id.localeCompare(b.scenario.id));
  writeFileSync(out, JSON.stringify({ models: ids, results }, null, 1));
}
if (process.argv[1]?.includes('v13-samples')) void main();
