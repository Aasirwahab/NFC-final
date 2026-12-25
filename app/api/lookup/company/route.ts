import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { spendDailyBudget } from '@/lib/security/budget';
import { env } from '@/lib/env';
import { decisionClient } from '@/lib/decisions/server';
import { findCompanySite } from '@/lib/lookup/company';
import { safeFetch } from '@/lib/http/safe-fetch';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { searchClient } from '@/lib/search/server';
import { SearchUnavailableError } from '@/lib/search/types';

const bodySchema = z.object({
  name: z.string().trim().min(2).max(160),
  place: z.string().trim().max(80).optional(),
  retry: z.boolean().optional(),
});

/** Search vendors can take a while; the default would cut the lookup short. */
export const maxDuration = 30;

/**
 * POST /api/lookup/company: likely official websites for a company name. Suggests
 * only; the rep taps the right one. 501 when no search provider is configured.
 */
export const POST = withRep(async (rep, request) => {
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);

  const search = searchClient();
  if (!search) return fail('search_not_configured', 501, { status: 'down' });

  const limit = await checkRateLimit('lookup', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  const over = await spendDailyBudget(rep.userId, 'lookups');
  if (over) return over;

  try {
    const lookup = await findCompanySite({
      search,
      signal: request.signal,
      deadline: AbortSignal.timeout(23_000),
      decision: decisionClient(),
      likelyMin: env.DECISION_LIKELY_MIN,
      name: parsed.data.name,
      place: parsed.data.place ?? null,
      bypassCache: parsed.data.retry === true,
      fetchPage: (url) => safeFetch(url),
    });
    return json(lookup);
  } catch (error) {
    if (error instanceof SearchUnavailableError)
      return fail('search_unavailable', 502, { status: 'down' });
    throw error;
  }
});
