import { fail, withRep } from '@/lib/api';
import type { RepIdentity } from '@/lib/db/server';
import { checkRateLimit } from '@/lib/security/rate-limit';

/**
 * `bucket` 'profileMinor' is for cheap, frequent writes (time zone, reordering), so
 * they never spend the budget for uploads and edits. Both are counted per rep.
 */
export function withProfileWrite<Args extends unknown[]>(
  handler: (rep: RepIdentity, request: Request, ...args: Args) => Promise<Response>,
  bucket: 'profile' | 'profileMinor' = 'profile',
) {
  return withRep(async (rep, request, ...args: Args) => {
    const limit = await checkRateLimit(bucket, rep.userId);
    if (!limit.allowed) {
      const response = fail('rate_limited', 429);
      response.headers.set('retry-after', String(limit.retryAfter));
      return response;
    }
    return handler(rep, request, ...args);
  });
}
