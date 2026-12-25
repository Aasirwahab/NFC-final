import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { spendDailyBudget } from '@/lib/security/budget';
import { env } from '@/lib/env';
import { modelSettings } from '@/lib/ai/registry';
import { decisionClient } from '@/lib/decisions/server';
import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import { profileSearchable } from '@/lib/lookup/picker-state';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { peopleSearchClient, searchClient } from '@/lib/search/server';
import { SearchUnavailableError } from '@/lib/search/types';
import type { RepIdentity } from '@/lib/db/server';
import { requestTiming, timed } from '@/lib/telemetry/server';

const bodySchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    /** The romanised form of a non-Latin name, from a card scan. */
    altName: z.string().trim().min(2).max(120).optional(),
    company: z.string().trim().max(160).optional(),
    /** The industry and problems the rep picked: business text that helps order namesakes. */
    niche: z.string().trim().max(80).optional(),
    problems: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
  })
  // A first name alone is a search only with the company beside it (a CJK or Thai name stands alone).
  .refine((b) => profileSearchable(b.name, b.company ?? ''), 'name and company');

const peopleHints = z.object({
  title: z
    .string()
    .trim()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
  place: z
    .string()
    .trim()
    .max(160)
    .nullish()
    .transform((value) => value ?? undefined),
});

/** Search vendors can take a while; the default would cut the lookup short. */
export const maxDuration = 30;

/**
 * POST /api/lookup/linkedin: candidate profiles for a name and company, from
 * search-result text only (LinkedIn is never fetched). Nothing returned here is
 * stored: the rep taps one and only that link is saved with the lead.
 */
export const POST = timed('linkedin_lookup', withRep(lookupLinkedIn));

async function lookupLinkedIn(rep: RepIdentity, request: Request) {
  const timer = requestTiming();
  timer?.step('body');
  const body = await readJson(request);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return fail('invalid_request', 400);

  const search = searchClient();
  const peopleSearch = env.PEOPLE_SEARCH_ENABLED ? peopleSearchClient() : undefined;
  if (!search && !peopleSearch) return fail('search_not_configured', 501, { status: 'down' });
  const hints = peopleSearch ? peopleHints.safeParse(body) : undefined;
  if (hints && !hints.success) return fail('invalid_request', 400);

  timer?.step('rate_limit');
  const limit = await checkRateLimit('lookup', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  timer?.step('budget');
  const over = await spendDailyBudget(rep.userId, 'lookups');
  if (over) return over;

  timer?.step('lookup');
  try {
    const decision = decisionClient();
    if (timer && decision) timer.model(modelSettings('decision').version);
    const lookup = await findLinkedInProfile({
      search,
      signal: request.signal,
      peopleSearch,
      onProviderCalls: timer?.providerCalls,
      decision,
      likelyMin: env.DECISION_LIKELY_MIN,
      name: parsed.data.name,
      altName: parsed.data.altName,
      company: parsed.data.company ?? null,
      ...hints?.data,
      context: { niche: parsed.data.niche, problems: parsed.data.problems },
    });
    return json(lookup);
  } catch (error) {
    if (error instanceof SearchUnavailableError)
      return fail('search_unavailable', 502, { status: 'down' });
    throw error;
  }
}
