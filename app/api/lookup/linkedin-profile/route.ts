import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { spendDailyBudget } from '@/lib/security/budget';
import { lookupLinkedInProfile, profileSlug } from '@/lib/lookup/linkedin-profile';
import { checkRateLimit } from '@/lib/security/rate-limit';
import { searchClient } from '@/lib/search/server';
import { SearchUnavailableError } from '@/lib/search/types';

const bodySchema = z.object({ url: z.string().trim().min(1).max(300) });

export const maxDuration = 30;

/**
 * POST /api/lookup/linkedin-profile: name, job title and company for a LinkedIn profile
 * link, from ONE web search for the link's own address (LinkedIn is never fetched). Nothing
 * is stored here: the form fills its own fields and the rep checks them.
 */
export const POST = withRep(async (rep, request) => {
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success || !profileSlug(parsed.data.url)) return fail('invalid_request', 400);

  const search = searchClient();
  if (!search) return fail('search_not_configured', 501, { status: 'down' });

  const limit = await checkRateLimit('lookup', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);

  const over = await spendDailyBudget(rep.userId, 'lookups');
  if (over) return over;

  try {
    let status: 'complete' | 'partial' = 'complete';
    const profile = await lookupLinkedInProfile({
      search,
      url: parsed.data.url,
      signal: request.signal,
      onPartial: () => {
        status = 'partial';
      },
    });
    return json({ profile, status });
  } catch (error) {
    if (error instanceof SearchUnavailableError)
      return fail('search_unavailable', 502, { status: 'down' });
    throw error;
  }
});
