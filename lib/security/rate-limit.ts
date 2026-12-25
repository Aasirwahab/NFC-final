import 'server-only';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { alert } from '@/lib/alert';
import { env } from '@/lib/env';

/**
 * Per-IP rate limits (spec §22.2).
 *
 * Codes are not secrets, but they are the only thing protecting a prospect's
 * details — hence the 8-character length AND these limits. The 404 limiter is the
 * one that matters: it is what makes walking the code space impractical.
 *
 * PUBLIC PAGES FAIL OPEN, DELIBERATELY (§24.3: "Redis down -> normal page"). The one
 * page that must never fail is `/c/[code]`, and refusing to render it because a cache
 * is unreachable would be the exact failure this product cannot have — a prospect
 * tapping a card and getting an error. While Redis is unreachable those limits are
 * still enforced per server instance, from memory (`memoryLimit`), which is weaker
 * than a shared counter but not nothing.
 *
 * PAID WORK FAILS CLOSED. Anything that spends money (the chat model, the daily
 * budgets) is refused when the limiter cannot run, because an outage must not turn
 * into unlimited model calls. The exception is a local or CI run with no Redis
 * configured at all, where there is nothing to be down; production cannot boot
 * without Redis (lib/env.schema.ts).
 */

const redis =
  env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN })
    : null;

/**
 * The §22.2 table, as code. Per-IP limits are generous on purpose: one venue Wi-Fi or
 * mobile-carrier NAT is one IP for a whole room. `landingMiss` only COUNTS unknown
 * codes; it never blocks a valid one.
 */
export const LIMITS = {
  /** GET /c/[code] */
  landing: { tokens: 200, window: '1 m' },
  /** GET /c/[code]/scan, before the browser loads the landing page. */
  screenScan: { tokens: 200, window: '1 m' },
  /** GET /c/[code] that resolves to nothing. Tighter, because this is enumeration. */
  landingMiss: { tokens: 10, window: '1 m' },
  /** POST /api/chat */
  chat: { tokens: 10, window: '1 m' },
  /** POST /api/landing/[code]/email */
  offerPerCard: { tokens: 3, window: '24 h' },
  landingEmail: { tokens: 3, window: '1 h' },
  /** Public contact and request operations, keyed independently by IP and card. */
  prospectAnswers: { tokens: 30, window: '1 m' },
  /** Contact or request submissions can send an alert. */
  prospectContact: { tokens: 5, window: '1 h' },
  /** POST /api/landing/[code]/share, per IP, spent only on a valid body. Generous: one booth Wi-Fi is one IP for a room (the per-card cap below bounds a card). */
  cardLeadIp: { tokens: 300, window: '1 h' },
  /** The same route per card, spent only once the card is confirmed to show a portfolio. */
  cardLeadCard: { tokens: 30, window: '1 h' },
  /** Rep-side lookups (company site, LinkedIn candidates): each one is a paid search call. */
  lookup: { tokens: 30, window: '10 m' },
  /** Profile and showcase writes, shared across routes per rep. */
  profile: { tokens: 30, window: '1 m' },
  /** Cheap, frequent profile writes (time zone, reordering), per rep, apart from `profile`. */
  profileMinor: { tokens: 120, window: '1 m' },
  /** POST /api/insignar/pilot: requests whose body does not parse, per IP. */
  pilotMalformed: { tokens: 20, window: '1 h' },
  /** Photographing a business card: its own budget, so lookups as you type never block a scan. */
  speech: { tokens: 20, window: '10 m' },
  cardScan: { tokens: 20, window: '10 m' },
  /** Best-effort browser timing, in its own per-rep bucket. */
  timing: { tokens: 60, window: '1 m' },
  browserCrash: { tokens: 5, window: '1 m' },
  /** GET /api/landing/[code]/status — polled every 3-8s by the crafting state, per IP and card. */
  landingStatus: { tokens: 60, window: '1 m' },
  /** The same route per IP across cards: an outer cap high enough for a room on one venue Wi-Fi. */
  landingStatusIp: { tokens: 200, window: '1 m' },
  /** POST /api/landing/[code]/remove: a prospect deleting their own record. */
  landingRemove: { tokens: 5, window: '1 h' },
  /** The same route per card across all IPs: an outer cap, so one venue Wi-Fi is not one bucket. */
  landingRemoveCard: { tokens: 30, window: '1 h' },
  /** POST /api/webhooks/cal, per IP, before the signature is checked. Generous: a burst of bookings from Cal.com's few IPs must not drop the retries. */
  calWebhook: { tokens: 600, window: '1 m' },
  /** POST /api/cards/screen: a rep showing a QR on screen. Outer cap over the database's own. */
  screenIssue: { tokens: 30, window: '10 m' },
  /** The early access form on the home page. */
  earlyAccess: { tokens: 60, window: '1 h' },
  /** Sign-in and sign-up server actions, per IP. */
  authSignIn: { tokens: 30, window: '1 m' },
  authSignUp: { tokens: 10, window: '1 m' },
  /** The same actions per IP + email: slows guessing one account's password. */
  authSignInEmail: { tokens: 5, window: '15 m' },
  authSignUpEmail: { tokens: 5, window: '15 m' },
  /** GET /report/[token], per IP: a manager's shared event report. */
  sharedReport: { tokens: 60, window: '1 m' },
  /** Emailed codes, per email alone (any IP): many IPs cannot share out the guessing of one code. */
  authCodeEmail: { tokens: 10, window: '15 m' },
} as const satisfies Record<string, { tokens: number; window: `${number} ${'m' | 'h' | 's'}` }>;

export type LimitName = keyof typeof LIMITS;

const limiters = new Map<LimitName, Ratelimit>();

function limiter(name: LimitName): Ratelimit | null {
  if (!redis) return null;

  let existing = limiters.get(name);
  if (!existing) {
    const { tokens, window } = LIMITS[name];
    existing = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(tokens, window),
      prefix: `taplead:rl:${name}`,
      analytics: false,
    });
    limiters.set(name, existing);
  }
  return existing;
}

export type RateLimitResult = {
  allowed: boolean;
  /** True when the limiter could not run at all, so the request was let through. */
  degraded: boolean;
  remaining: number;
  /** Seconds until the caller may retry. Only meaningful when `allowed` is false. */
  retryAfter: number;
};

const ALLOWED_DEGRADED: RateLimitResult = {
  allowed: true,
  degraded: true,
  remaining: Number.POSITIVE_INFINITY,
  retryAfter: 0,
};

const DENIED_DEGRADED: RateLimitResult = {
  allowed: false,
  degraded: true,
  remaining: 0,
  retryAfter: 30,
};

/** Limits that guard paid work: refused, not waved through, when Redis is unusable. */
const FAIL_CLOSED: ReadonlySet<LimitName> = new Set<LimitName>(['chat', 'authCodeEmail']);

/**
 * "Nothing to be down" only holds off production with no Redis configured. With Redis
 * configured (an outage) or in production (a misconfiguration the env schema should
 * have caught), an unusable limiter is a real incident.
 */
function redisExpected(): boolean {
  return redis !== null || env.VERCEL_ENV === 'production';
}

const DEGRADED_LOG_EVERY_MS = 60_000;
const lastDegradedLog = new Map<string, number>();

/** Logs the outage and raises the `redis_degraded` alert, at most once a minute per limit. */
function reportDegraded(name: string, reason: string, failedClosed: boolean): void {
  if (!redisExpected()) return;
  const now = Date.now();
  if (now - (lastDegradedLog.get(name) ?? 0) < DEGRADED_LOG_EVERY_MS) return;
  lastDegradedLog.set(name, now);
  alert('redis_degraded', { limit: name, reason, failedClosed });
}

const memoryHits = new Map<string, number[]>();
const MEMORY_MAX_KEYS = 5_000;

/** Window length in ms for a `{ window: '10 m' }` style limit. */
function windowMs(window: string): number {
  const [amount, unit] = window.split(' ');
  return Number(amount) * { s: 1_000, m: 60_000, h: 3_600_000 }[unit as 's' | 'm' | 'h'];
}

/**
 * A per-instance sliding window, used only while Redis is unreachable. Each serverless
 * instance counts on its own, so the real ceiling is limit x instances, but a script
 * hammering one instance is still stopped.
 */
function memoryLimit(name: LimitName, key: string): RateLimitResult {
  const { tokens, window } = LIMITS[name];
  const span = windowMs(window);
  const now = Date.now();
  const id = `${name}:${key}`;
  const hits = (memoryHits.get(id) ?? []).filter((t) => now - t < span);
  if (hits.length >= tokens) {
    memoryHits.set(id, hits);
    return {
      allowed: false,
      degraded: true,
      remaining: 0,
      retryAfter: Math.max(1, Math.ceil(((hits[0] ?? now) + span - now) / 1000)),
    };
  }
  hits.push(now);
  if (memoryHits.size >= MEMORY_MAX_KEYS && !memoryHits.has(id)) memoryHits.clear();
  memoryHits.set(id, hits);
  return { allowed: true, degraded: true, remaining: tokens - hits.length, retryAfter: 0 };
}

/** What to answer when the shared limiter cannot run. */
function degradedLimit(name: LimitName, key: string, reason: string): RateLimitResult {
  if (FAIL_CLOSED.has(name) && redisExpected()) {
    reportDegraded(name, reason, true);
    return DENIED_DEGRADED;
  }
  // No Redis at all (local, CI): nothing to enforce, as before.
  if (!redisExpected()) return ALLOWED_DEGRADED;
  reportDegraded(name, reason, false);
  return memoryLimit(name, key);
}

export async function checkRateLimit(name: LimitName, key: string): Promise<RateLimitResult> {
  const instance = limiter(name);

  if (!instance) return degradedLimit(name, key, 'redis_not_configured');

  try {
    const { success, remaining, reset, reason } = await instance.limit(key);
    // A slow Redis can RESOLVE with success: true and reason 'timeout': the limiter gave up
    // and let the call through. That is an outage, not a healthy answer.
    if (reason === 'timeout') throw new Error('rate limiter timed out');
    return {
      allowed: success,
      degraded: false,
      remaining,
      retryAfter: Math.max(0, Math.ceil((reset - Date.now()) / 1000)),
    };
  } catch (error) {
    // §24.3: a Redis outage must not take the landing page with it.
    console.error(
      JSON.stringify({
        event: 'rate_limit_unavailable',
        limit: name,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return degradedLimit(name, key, 'redis_error');
  }
}

const dailyLimiters = new Map<string, Ratelimit>();

/**
 * A per-key allowance that resets at midnight UTC (fixed one-day windows are
 * aligned to the Unix epoch). Used for the per-user paid-work budgets in
 * `budget.ts`. These guard spend, so they FAIL CLOSED when Redis is unusable
 * (`allowed: false, degraded: true`); with no Redis configured at all (local, CI)
 * they allow, as before.
 */
export async function checkDailyBudget(
  name: string,
  key: string,
  tokens: number,
): Promise<RateLimitResult> {
  if (!redis) {
    if (!redisExpected()) return ALLOWED_DEGRADED;
    reportDegraded(name, 'redis_not_configured', true);
    return DENIED_DEGRADED;
  }

  const id = `${name}:${tokens}`;
  let instance = dailyLimiters.get(id);
  if (!instance) {
    instance = new Ratelimit({
      redis,
      limiter: Ratelimit.fixedWindow(tokens, '1 d'),
      prefix: `taplead:budget:${name}`,
      analytics: false,
    });
    dailyLimiters.set(id, instance);
  }

  try {
    const { success, remaining, reset, reason } = await instance.limit(key);
    if (reason === 'timeout') throw new Error('rate limiter timed out');
    return {
      allowed: success,
      degraded: false,
      remaining,
      retryAfter: Math.max(0, Math.ceil((reset - Date.now()) / 1000)),
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'rate_limit_unavailable',
        limit: name,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    reportDegraded(name, 'redis_error', true);
    return DENIED_DEGRADED;
  }
}

/**
 * The caller's IP, from the proxy headers Vercel sets.
 *
 * These headers are attacker-controlled anywhere they are not set by a trusted
 * proxy, so this is a rate-limiting key and nothing more. Nothing is authorised
 * on the basis of it.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first || headers.get('x-real-ip') || 'unknown';
}

/**
 * Chat strike counters (prompt-injection lockout). A strike is a pre-filter hit, a model
 * `injection` outcome or a prompt-leak replacement. Fixed counters with an expiry, kept
 * apart from the sliding-window limiters. With Redis unconfigured (local, CI) every count
 * reads 0. With Redis configured but failing, `readStrikes` reads as locked: the chat is
 * paid work and already refused by its rate limit in that state, so this is the same
 * answer, not an extra one.
 */
const STRIKE_PREFIX = 'taplead:chat:strike:';

export async function readStrikes(key: string): Promise<number> {
  if (!redis) return 0;
  try {
    return Number((await redis.get<number>(`${STRIKE_PREFIX}${key}`)) ?? 0) || 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'chat_strikes_unavailable',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    reportDegraded('chat-strikes', 'redis_error', true);
    return Number.POSITIVE_INFINITY;
  }
}

/** Adds a strike and returns the new count (0 when the counter is unavailable). */
export async function addStrike(key: string, ttlSeconds: number): Promise<number> {
  if (!redis) return 0;
  try {
    const redisKey = `${STRIKE_PREFIX}${key}`;
    // One round trip: a key can never be left without an expiry.
    const [count] = await redis
      .multi()
      .incr(redisKey)
      .expire(redisKey, ttlSeconds, 'NX')
      .exec<[number, number]>();
    return count;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'chat_strikes_unavailable',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return 0;
  }
}
