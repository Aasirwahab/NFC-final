import { FixedApiError } from '@/lib/http/fixed-api';
import type { JobHandler } from '@/lib/jobs/types';
import { canonicalProfileUrl, isSafeProfileUrl, profileNameMatch } from './match';
import type { FetchedProfile, PersonFacts, PersonProvider } from './types';

/** The cached outcome of an earlier lookup of the same link, newer than CACHE_DAYS. */
export const CACHE_DAYS = 30;

export type LoadedLead = {
  status: string;
  url: string;
  userId: string;
  leadName: string | null;
  /** The session's link as it is now, canonical. */
  currentUrl: string | null;
  sessionActive: boolean;
};

export type FinishResult = {
  status: 'done' | 'not_matched' | 'error' | 'skipped';
  evidence: string;
  match?: 'exact' | 'close';
  profileName?: string | null;
  facts?: PersonFacts;
  costUsd?: number;
  /** Kept from the cached lookup, so a copy never extends the 30 days. */
  fetchedAt?: string;
};

export type ProfileFetchDeps = {
  /** Null when the feature is off (no token): jobs then finish quietly as skipped. */
  provider: PersonProvider | null;
  load(sessionId: string): Promise<LoadedLead | null>;
  /** A finished lookup of this link by THIS rep (never another rep's, never an erased lead's), under CACHE_DAYS old. */
  cached(
    url: string,
    userId: string,
  ): Promise<{ profile: FetchedProfile; fetchedAt: string } | null>;
  /** Spends one of the rep's daily lookups. False when the cap is used up. */
  spendBudget(userId: string): Promise<boolean>;
  /** Only ever changes a row that is still queued and still holds this link. */
  finish(sessionId: string, url: string, result: FinishResult): Promise<void>;
  log(event: string, details: Record<string, unknown>): void;
};

/** Only a 429, a 5xx or a network failure: the actor had not (provably) run. A timeout may already be paid for. */
function retryable(error: unknown): boolean {
  return (
    error instanceof FixedApiError &&
    (error.reason === 'network' ||
      (error.reason === 'status' && (error.status === 429 || (error.status ?? 0) >= 500)))
  );
}

const facts = (p: FetchedProfile): PersonFacts => ({
  title: p.title,
  company: p.company,
  headline: p.headline,
  roles: p.roles,
  country: p.country,
  ...(p.photoUrl ? { photoUrl: p.photoUrl } : {}),
});

export function createProfileFetchHandler(deps: ProfileFetchDeps): JobHandler {
  return async (context) => {
    const sessionId = context.job.session_id;
    if (!sessionId) return;
    const loaded = await deps.load(sessionId);
    if (!loaded || loaded.status !== 'queued') return;
    const { url } = loaded;
    const end = (result: FinishResult) => deps.finish(sessionId, url, result);

    try {
      if (!loaded.sessionActive)
        return await end({ status: 'skipped', evidence: 'session voided' });
      // The link was edited since this job was queued; the newer job handles it.
      if (loaded.currentUrl !== url)
        return await end({ status: 'skipped', evidence: 'link changed' });
      if (!deps.provider) return await end({ status: 'skipped', evidence: 'feature off' });

      const hit = await deps.cached(url, loaded.userId);
      let profile: FetchedProfile | null = hit?.profile ?? null;
      let costUsd = 0;
      if (!hit) {
        // The rep may have pressed "Not them? Remove" (or changed the link) while this job
        // waited, or while the debit below was in flight: look again before every paid call.
        // Returns what to do instead of calling the provider, or null to go ahead.
        const recheck = async (): Promise<FinishResult | 'stop' | null> => {
          const again = await deps.load(sessionId);
          if (!again || again.status !== 'queued' || again.url !== url) return 'stop';
          if (!again.sessionActive) return { status: 'skipped', evidence: 'session voided' };
          // The link changed under this job: close the old row; the new save queues its own.
          if (again.currentUrl !== url) return { status: 'skipped', evidence: 'link changed' };
          return null;
        };
        const stopped = async (r: FinishResult | 'stop') => (r === 'stop' ? undefined : end(r));
        const first = await recheck();
        if (first) return await stopped(first);
        if (!isSafeProfileUrl(url))
          return await end({ status: 'skipped', evidence: 'invalid link' });
        // One debit per actor start: a retry is a second start and costs a second lookup.
        let result;
        let attempt = 0;
        for (;;) {
          if (attempt > 0) {
            const next = await recheck();
            if (next) return await stopped(next);
          }
          if (!(await deps.spendBudget(loaded.userId))) {
            return await end(
              attempt === 0
                ? { status: 'skipped', evidence: 'daily cap reached' }
                : { status: 'error', evidence: 'lookup failed (daily cap reached)' },
            );
          }
          // The debit awaited: the row may have been removed meanwhile. No provider call then.
          const after = await recheck();
          if (after) return await stopped(after);
          try {
            result = await deps.provider.fetchProfile(url);
            break;
          } catch (error) {
            // A timeout is never retried (the run may have started and been paid for); a 429,
            // 5xx or network failure once, before any run.
            if (attempt++ === 0 && retryable(error)) continue;
            // Quiet: no throw, so no job retry.
            const reason = error instanceof FixedApiError ? error.reason : 'unknown';
            deps.log('profile_fetch_failed', { sessionId, reason });
            return await end({ status: 'error', evidence: `lookup failed (${reason})` });
          }
        }
        profile = result.profile;
        costUsd = result.costUsd;
        deps.log('profile_fetch_done', {
          sessionId,
          found: Boolean(profile),
          latencyMs: result.latencyMs,
          costUsd,
        });
      }

      if (!profile)
        return await end({ status: 'not_matched', evidence: 'no profile found', costUsd });
      const match = profileNameMatch(loaded.leadName, profile.name);
      const urlOnly = !loaded.leadName?.trim() && canonicalProfileUrl(profile.profileUrl) === url;
      if (match === 'different' && !urlOnly) {
        return await end({ status: 'not_matched', evidence: 'name mismatch', costUsd });
      }
      return await end({
        status: 'done',
        evidence: urlOnly
          ? 'profile URL matches'
          : match === 'exact'
            ? 'name matches'
            : 'name is close',
        ...(match !== 'different' ? { match } : {}),
        profileName: profile.name,
        facts: facts(profile),
        costUsd,
        fetchedAt: hit?.fetchedAt,
      });
    } catch (error) {
      // A database failure: let the runner retry; on its last attempt close the row.
      if (context.job.attempts >= context.job.max_attempts) {
        await end({ status: 'error', evidence: 'job failed; attempts exhausted' }).catch(() => {});
      }
      throw error;
    }
  };
}
