import { callFixedApi, FixedApiError } from '@/lib/http/fixed-api';
import type { JobHandler } from '@/lib/jobs/types';
import { matchedEmail } from './match';

export const FINDER_TIMEOUT_MS = 12_000;
export const FINDER_CACHE_MS = 30 * 86_400_000;

export async function findWithAnymail(key: string, name: string, domain: string) {
  const result = await callFixedApi({
    url: 'https://api.anymailfinder.com/v5.1/find-email/person',
    headers: { Authorization: key },
    body: { full_name: name, domain },
    timeoutMs: FINDER_TIMEOUT_MS,
    redirect: 'error',
  });
  if (!result || typeof result !== 'object' || !('email_status' in result)) {
    throw new Error('Unexpected finder response');
  }
  return result.email_status === 'valid' && 'email' in result
    ? matchedEmail(result.email, name, domain)
    : null;
}

export type FinderIdentity = { name: string; domain: string };
type Result = { email: string | null; checkedAt: string | null };

export function createEmailFinderHandler(deps: {
  load: () => Promise<FinderIdentity | null>;
  cached: (identity: FinderIdentity) => Promise<Result | null>;
  reserve: () => Promise<string | null>;
  find: (name: string, domain: string) => Promise<string | null>;
  finish: (result: Result) => Promise<void>;
}): JobHandler {
  return async ({ job, step }) => {
    await step('email_finder', FINDER_TIMEOUT_MS + 2500, async () => {
      const identity = await deps.load();
      if (!identity) return null;
      const cached = await deps.cached(identity);
      if (cached) {
        await deps.finish(cached);
        return null;
      }

      // Re-read the live lead and reserve this attempt together, after the cache lookup.
      const name = await deps.reserve();
      if (name === null) return null;
      let result: Result = { email: null, checkedAt: null };
      if (name) {
        try {
          const email = await deps.find(name, identity.domain);
          result = { email, checkedAt: new Date().toISOString() };
        } catch (error) {
          const permanent =
            error instanceof FixedApiError && [400, 401, 402, 403].includes(error.status ?? 0);
          if (!permanent && job.attempts < job.max_attempts) {
            // The queue retries with backoff, including timeouts. Never log raw provider output.
            throw new Error(
              error instanceof FixedApiError ? 'Finder ' + error.reason : 'Finder unavailable',
            );
          }
        }
      }
      await deps.finish(result);
      return null;
    });
  };
}
