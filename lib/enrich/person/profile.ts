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
  backups?: readonly PersonProvider[];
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
        const backups = deps.backups?.slice(0, 2) ?? [];
        const chain = [deps.provider, ...backups];
        const started = Date.now();
        for (let attempt = 0; attempt < chain.length; attempt++) {
          if (attempt > 0) {
            const next = await recheck();
            if (next) return await stopped(next);
          }
          if (!(await deps.spendBudget(loaded.userId))) {
            if (profile) break;
            return await end(
              attempt === 0
                ? { status: 'skipped', evidence: 'daily cap reached' }
                : { status: 'error', evidence: 'lookup failed (daily cap reached)', costUsd },
            );
          }
          const after = await recheck();
          if (after) return await stopped(after);
          try {
            const answer = await chain[attempt]!.fetchProfile(url);
            costUsd += answer.costUsd;
            const candidate = answer.profile;
            if (!candidate) continue;
            const sameUrl = canonicalProfileUrl(candidate.profileUrl) === url;
            const exact = loaded.leadName?.trim()
              ? profileNameMatch(loaded.leadName, candidate.name) === 'exact'
              : sameUrl;
            if (backups.length && attempt > 0 && (!sameUrl || !exact || !candidate.name)) continue;
            if (!profile) profile = candidate;
            else if (
              candidate.photoUrl &&
              profileNameMatch(profile.name, candidate.name) === 'exact'
            ) {
              profile = { ...profile, photoUrl: candidate.photoUrl };
            }
            // Never rescue an identity mismatch by trying other providers.
            if (profile.photoUrl || !exact || (candidate.profileUrl && !sameUrl)) break;
          } catch (error) {
            const limited = error instanceof FixedApiError && error.status === 429;
            if (!backups.length && attempt === 0 && retryable(error)) chain.push(deps.provider);
            if (retryable(error) && attempt + 1 < chain.length && !(limited && backups.length))
              continue;
            const reason = error instanceof FixedApiError ? error.reason : 'unknown';
            deps.log('profile_fetch_failed', { sessionId, reason });
            if (profile) break;
            return await end({ status: 'error', evidence: `lookup failed (${reason})`, costUsd });
          }
        }
        deps.log('profile_fetch_done', {
          sessionId,
          found: Boolean(profile),
          latencyMs: Date.now() - started,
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
