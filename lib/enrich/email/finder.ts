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
  if (result && typeof result === 'object' && 'email_status' in result) {
    switch (result.email_status) {
      case 'valid':
        if ('email' in result && typeof result.email === 'string')
          return matchedEmail(result.email, name, domain);
        break;
      case 'invalid':
      case 'risky':
      case 'not_found':
        return null;
    }
  }
  throw new Error('Unexpected finder response');
}

function secondsUntilNextUtcDay() {
  const tomorrow = new Date();
  tomorrow.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((tomorrow.getTime() - Date.now()) / 1000));
}

export type FinderIdentity = { name: string; domain: string };
type Result = { email: string | null; checkedAt: string };

export function createEmailFinderHandler(deps: {
  load: () => Promise<FinderIdentity | null>;
  cached: (identity: FinderIdentity) => Promise<Result | null | 'suppressed'>;
  reserve: () => Promise<string | null>;
  find: (name: string, domain: string) => Promise<string | null>;
  finish: (result: Result) => Promise<void>;
}): JobHandler {
  return async ({ step, defer }) => {
    await step('email_finder', FINDER_TIMEOUT_MS + 2500, async () => {
      const identity = await deps.load();
      if (!identity) return null;
      const cached = await deps.cached(identity);
      if (cached === 'suppressed') return null;
      if (cached) {
        await deps.finish(cached);
        return null;
      }

      // Re-read the live lead and reserve its daily slot together.
      const name = await deps.reserve();
      if (name === null) return null;
      if (!name) return defer(secondsUntilNextUtcDay());
      let email: string | null;
      try {
        email = await deps.find(name, identity.domain);
      } catch (error) {
        // Configuration and account faults get a slower retry than transient transport faults.
        // Never log provider output.
        if (error instanceof FixedApiError && [400, 401, 402, 403].includes(error.status ?? 0))
          return defer(secondsUntilNextUtcDay());
        throw new Error(
          error instanceof FixedApiError ? 'Finder ' + error.reason : 'Finder unavailable',
        );
      }
      await deps.finish({ email, checkedAt: new Date().toISOString() });
      return null;
    });
  };
}
