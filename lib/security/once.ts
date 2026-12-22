import 'server-only';
import { Redis } from '@upstash/redis';
import { env } from '@/lib/env';

/**
 * "Has this already happened in the last N seconds?"
 *
 * Used for the 60-second same-IP view dedupe (§10.4). Separate from the rate
 * limiters because the semantics differ: a limiter refuses a request, this one
 * suppresses a side effect while the request itself proceeds normally.
 */

const redis =
  env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN })
    : null;

/** A Redis call that has not answered in this long is treated as an outage. */
const REDIS_DEADLINE_MS = 1_500;

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`redis did not answer in ${ms}ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Returns true if the caller is the first to claim `key` within `seconds`.
 *
 * Fails OPEN: with no Redis, or with Redis unreachable, every caller wins the
 * claim. For the view counter that means a refresh may be counted twice, which is
 * a slightly inflated number — strictly better than a page that fails to render
 * or a first view that goes unrecorded, since an unrecorded first view silently
 * suppresses the no-tap follow-up (§19.3).
 *
 * `failClosed: true` is for work that must not repeat (the daily retention purge, which
 * would otherwise run every minute through a Redis outage): an unreachable Redis, or a
 * production deploy with none, means "someone else has it" and the caller skips.
 */
export async function claimOnce(
  key: string,
  seconds: number,
  options: { failClosed?: boolean; timeoutMs?: number } = {},
): Promise<boolean> {
  if (!redis) return !(options.failClosed && env.VERCEL_ENV === 'production');

  try {
    const result = await withDeadline(
      redis.set(`taplead:once:${key}`, '1', { nx: true, ex: seconds }),
      options.timeoutMs ?? REDIS_DEADLINE_MS,
    );
    return result === 'OK';
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'dedupe_unavailable',
        key,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return !options.failClosed;
  }
}

/** Gives a claim back (best effort), e.g. after the work it guarded failed, so a retry can win it. */
export async function releaseOnce(key: string): Promise<void> {
  if (!redis) return;
  try {
    await withDeadline(redis.del(`taplead:once:${key}`), REDIS_DEADLINE_MS);
  } catch {
    // The claim expires on its own.
  }
}

/**
 * Holds `key` for `seconds` regardless of who holds it now (best effort): a flag such as
 * "done for today" or a cooldown, not a lease. A lease that must not be taken over uses
 * acquireLease and its token.
 */
export async function holdOnce(key: string, seconds: number): Promise<void> {
  if (!redis) return;
  try {
    await withDeadline(redis.set(`taplead:once:${key}`, '1', { ex: seconds }), REDIS_DEADLINE_MS);
  } catch {
    // The next run retries.
  }
}

/**
 * Whether a flag set by holdOnce or claimOnce is up. With `failClosed`, no Redis in
 * production or an unreachable one counts as up ("someone has it"), so the caller skips.
 */
export async function isHeld(
  key: string,
  options: { failClosed?: boolean } = {},
): Promise<boolean> {
  if (!redis) return Boolean(options.failClosed && env.VERCEL_ENV === 'production');
  try {
    return (await withDeadline(redis.exists(`taplead:once:${key}`), REDIS_DEADLINE_MS)) > 0;
  } catch {
    return Boolean(options.failClosed);
  }
}

// A lease belongs to whoever holds its token. Renew and release compare the token inside
// Redis, so a delayed command from an expired holder cannot touch its successor's lease.
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

const PUBLISH = `if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[2], '1', 'EX', ARGV[2]) return 1 end return 0`;

/**
 * Sets the flag `flagKey` (read by isHeld) for `seconds`, but only while `token` still holds
 * the lease on `leaseKey`: checked and written in one atomic Redis script, so a holder whose
 * lease expired cannot publish "done" or a cooldown over its successor's run. Returns whether
 * it was written. The two keys are in different hash slots: fine on Upstash's single-shard
 * REST service, a CROSSSLOT error on Redis Cluster (then give them a shared {hash tag}). With no Redis there is nothing to publish and nobody to race: true.
 */
export async function publishIfLeased(
  leaseKey: string,
  token: string,
  flagKey: string,
  seconds: number,
): Promise<boolean> {
  if (!redis) return true;
  try {
    const written = await withDeadline(
      redis.eval(
        PUBLISH,
        [`taplead:lease:${leaseKey}`, `taplead:once:${flagKey}`],
        [token, String(seconds)],
      ),
      REDIS_DEADLINE_MS,
    );
    return Number(written) === 1;
  } catch {
    return false;
  }
}

/**
 * Takes the lease on `key` for `seconds`. Returns its token, or null when someone holds it.
 * Fails closed like claimOnce({ failClosed }) when Redis is down or missing in production;
 * with no Redis outside production the caller gets a token that renews and releases as no-ops.
 */
export async function acquireLease(key: string, seconds: number): Promise<string | null> {
  const token = crypto.randomUUID();
  if (!redis) return env.VERCEL_ENV === 'production' ? null : token;
  try {
    const result = await withDeadline(
      redis.set(`taplead:lease:${key}`, token, { nx: true, ex: seconds }),
      REDIS_DEADLINE_MS,
    );
    return result === 'OK' ? token : null;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'lease_unavailable',
        key,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

/** Sets the lease's remaining time to `seconds`, only while `token` still holds it. Best effort. */
export async function renewLease(key: string, token: string, seconds: number): Promise<boolean> {
  if (!redis) return true;
  try {
    const kept = await withDeadline(
      redis.eval(RENEW, [`taplead:lease:${key}`], [token, String(seconds)]),
      REDIS_DEADLINE_MS,
    );
    return Number(kept) === 1;
  } catch {
    return false;
  }
}

/** Gives the lease back, only while `token` still holds it. Best effort: it expires on its own. */
export async function releaseLease(key: string, token: string): Promise<void> {
  if (!redis) return;
  try {
    await withDeadline(redis.eval(RELEASE, [`taplead:lease:${key}`], [token]), REDIS_DEADLINE_MS);
  } catch {
    // The lease expires on its own.
  }
}

/** Records "this succeeded now" under `key` for `seconds`. Best effort: never throws. */
export async function setMarker(key: string, seconds: number): Promise<void> {
  if (!redis) return;
  try {
    await withDeadline(
      redis.set(`taplead:marker:${key}`, new Date().toISOString(), { ex: seconds }),
      REDIS_DEADLINE_MS,
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'marker_unavailable',
        key,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/** When `key` was last marked (ISO string), or null if never, expired or Redis is unusable. */
export async function readMarker(key: string): Promise<string | null> {
  if (!redis) return null;
  try {
    return (
      (await withDeadline(redis.get<string>(`taplead:marker:${key}`), REDIS_DEADLINE_MS)) ?? null
    );
  } catch {
    return null;
  }
}

/** Pings Redis with a short deadline: 'unconfigured' (local, CI), 'ok', or 'down' with the reason. */
export async function pingRedis(
  timeoutMs = 1_000,
): Promise<{ status: 'ok' | 'unconfigured' } | { status: 'down'; reason: string }> {
  if (!redis) return { status: 'unconfigured' };
  try {
    await withDeadline(redis.ping(), timeoutMs);
    return { status: 'ok' };
  } catch (error) {
    return { status: 'down', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Bounded, best-effort Redis work. A caller can choose a shorter deadline for optional work. */
export async function withRedis<T>(
  work: (client: Redis) => Promise<T>,
  timeoutMs = REDIS_DEADLINE_MS,
): Promise<T | null> {
  if (!redis) return null;
  try {
    return await withDeadline(work(redis), timeoutMs);
  } catch {
    return null;
  }
}
