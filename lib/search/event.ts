import 'server-only';
import { acquireLease, releaseLease, withRedis } from '@/lib/security/once';
import { probeSearch, searchProbeTargets } from './server';
import { REAL_SEARCH_KEY, readProviderStates } from './state';

const LIVE = 'taplead:search:event-until';
const COOLDOWN = 'taplead:search:event-probed';
const LEASE = 'event-search';
const IDLE_SECONDS = 30 * 60;
const CLAIM = `
local eventEnd = tonumber(redis.call('GET', KEYS[1]) or '0')
if eventEnd <= tonumber(ARGV[1]) or redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
if redis.call('SET', KEYS[3], '1', 'NX', 'EX', ARGV[2]) then return 1 end
return 0
`;

export async function eventLiveUntil(): Promise<number | null> {
  const end = await withRedis((redis) => redis.get<number>(LIVE));
  return end && end > Date.now() ? end : null;
}

export async function setEventLive(minutes: number): Promise<boolean> {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 12 * 60) return false;
  return (
    (await withRedis((redis) =>
      redis.set(LIVE, Date.now() + minutes * 60_000, { ex: minutes * 60 }),
    )) === 'OK'
  );
}

async function idleWhileLive() {
  const activity = await withRedis((redis) =>
    redis.mget<(number | null)[]>(LIVE, REAL_SEARCH_KEY, COOLDOWN),
  );
  return Boolean(activity?.[0] && activity[0] > Date.now() && !activity[1] && !activity[2]);
}

export async function runEventSearch(): Promise<void> {
  if (!(await idleWhileLive())) return;
  const lease = await acquireLease(LEASE, 60);
  if (!lease) return;
  try {
    const targets = searchProbeTargets();
    const states = await readProviderStates(targets.map(({ provider }) => provider));
    if (!states) return;
    const target = targets
      .map((target, i) => ({
        target,
        lastOutcome: Math.max(states[i]?.lastSuccess ?? 0, states[i]?.lastFailure ?? 0),
      }))
      .sort((a, b) => a.lastOutcome - b.lastOutcome)[0]?.target;
    if (!target) return;
    const claimed = await withRedis((redis) =>
      redis.eval<[number, number], number>(
        CLAIM,
        [LIVE, REAL_SEARCH_KEY, COOLDOWN],
        [Date.now(), IDLE_SECONDS],
      ),
    );
    if (claimed === 1) await probeSearch(target);
  } catch {
    // A test search must never interfere with the cron's regular work.
  } finally {
    await releaseLease(LEASE, lease);
  }
}
