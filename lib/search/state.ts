import 'server-only';
import type { Redis } from '@upstash/redis';

/** Keep the injected search functions usable without server configuration. */
async function withRedis<T>(
  work: (redis: Redis) => Promise<T>,
  timeout: number,
): Promise<T | null> {
  try {
    const once = await import('@/lib/security/once');
    return await once.withRedis(work, timeout);
  } catch {
    return null;
  }
}

export type SearchProvider = 'brave' | 'serper' | 'serpapi' | 'exa' | 'exa_people' | 'mock';

type ProviderState = {
  lastSuccess?: number;
  lastFailure?: number;
  reason?: string;
  skipUntil?: number;
};

const key = (provider: SearchProvider) => `taplead:search:provider:${provider}`;
const REDIS_MS = 200;
const RECENT_MS = 86_400_000;
export const REAL_SEARCH_KEY = 'taplead:search:last-real';

// A late write cannot replace newer evidence. The last success and failure are retained
// independently, and the streak and cooldown move with the latest outcome.
const RECORD = `
local state = cjson.decode(redis.call('GET', KEYS[1]) or '{}')
local at = tonumber(ARGV[1])
local lastSuccess = state.lastSuccess or 0
local lastFailure = state.lastFailure or 0
local streak = 0
if ARGV[2] == '' then
  if at >= lastSuccess then state.lastSuccess = at end
  if at >= lastFailure then
    state.streak = 0
    state.skipUntil = 0
  end
elseif at >= lastFailure then
  state.lastFailure = at
  state.reason = ARGV[2]
  if at >= lastSuccess then
    streak = (state.streak or 0) + 1
    state.streak = streak
    state.skipUntil = math.max(state.skipUntil or 0, tonumber(ARGV[3]))
  end
end
redis.call('SET', KEYS[1], cjson.encode(state), 'EX', 172800)
return streak
`;

export function readProviderStates(providers: SearchProvider[]) {
  if (!providers.length) return Promise.resolve([]);
  return withRedis(
    (redis) => redis.mget<(ProviderState | null)[]>(...providers.map(key)),
    REDIS_MS,
  );
}

export function recordProviderOutcome(
  provider: SearchProvider,
  at: number,
  failure?: { status: number | null; reason: string },
) {
  const status = failure?.status;
  const delay =
    status === 429 ? 60_000 : status === 401 || status === 402 || status === 403 ? 600_000 : 0;
  return withRedis(
    (redis) =>
      redis.eval<[number, string, number], number>(
        RECORD,
        [key(provider)],
        [at, failure?.reason ?? '', delay ? at + delay : 0],
      ),
    REDIS_MS,
  );
}

export function markRealSearch() {
  return withRedis((redis) => redis.set(REAL_SEARCH_KEY, 1, { ex: 1800 }), REDIS_MS);
}

export async function readSearchHealth(providers: SearchProvider[]): Promise<{
  status: 'ok' | 'degraded' | 'down' | 'unknown';
  reasons: string[];
}> {
  if (!providers.length) return { status: 'unknown', reasons: [] };
  const rows = await readProviderStates(providers);
  const cutoff = Date.now() - RECENT_MS;
  let failed = 0;
  let healthy = 0;
  const reasons: string[] = [];
  providers.forEach((provider, i) => {
    const { lastSuccess = 0, lastFailure = 0, reason } = rows?.[i] ?? {};
    if (Math.max(lastSuccess, lastFailure) < cutoff) reasons.push(`${provider}: no recent check`);
    else if (lastSuccess > lastFailure) healthy++;
    else {
      failed++;
      // Return only the finite vocabulary emitted by the providers.
      const safeReason = /^(?:http_[1-5][0-9]{2}|timeout|network|invalid_response|unknown)$/.test(
        reason ?? '',
      )
        ? reason
        : 'unknown';
      reasons.push(`${provider}: ${safeReason}`);
    }
  });
  const status =
    healthy === providers.length
      ? 'ok'
      : failed > 0 && healthy === 0
        ? 'down'
        : failed || healthy
          ? 'degraded'
          : 'unknown';
  return { status, reasons };
}
