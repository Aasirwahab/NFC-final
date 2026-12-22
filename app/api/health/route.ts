import { NextResponse } from 'next/server';
import { alert } from '@/lib/alert';
import { env } from '@/lib/env';
import { PRODUCTION_MOCK_MODELS } from '@/lib/env.schema';
import { serviceClient } from '@/lib/db/service';
import { NOT_CANCELLED_FILTER } from '@/lib/jobs/cancel-reasons';
import { handlers } from '@/lib/jobs/handlers';
import { searchProbeTargets } from '@/lib/search/server';
import { readSearchHealth } from '@/lib/search/state';
import { claimOnce, pingRedis } from '@/lib/security/once';

/**
 * GET /api/health — liveness plus a dependency check (spec §15.1).
 *
 * Used by the CI smoke step and by uptime monitoring. It reports on Redis but
 * never fails because of it: Redis fails open by design, so a Redis outage is a
 * degraded system, not a dead one (§24.3). A queue whose oldest due job has waited
 * longer than QUEUE_STALE_MINUTES is unhealthy: the kick and the cron sweep are both
 * failing, and no lead is being processed. Jobs that went dead in the last day (retries
 * spent: a lead that will never be processed without a human) are reported, not failed.
 * Dead jobs are `deadJobs: 'degraded'` (still 200, alerted once per job).
 * An unreachable database or a stalled queue returns 503. Search uses stored outcomes
 * and a search outage degrades the response body without affecting HTTP status.
 * `checks.redis` is a real ping with a 1s deadline.
 * `checks.enrichment` is degraded (still 200) when pitches are switched off, so a deploy
 * with no pitch model is visible to monitoring; `checks.models` likewise when MODEL_PITCH,
 * MODEL_CHAT, MODEL_RESEARCH or SEARCH_PROVIDER is the offline mock.
 */
export const dynamic = 'force-dynamic';

const QUEUE_STALE_MINUTES = 10;
const DEAD_JOB_WINDOW_HOURS = 24;
const REDIS_PING_MS = 1_000;

// Anonymous callers share one answer for a few seconds, so health is not a cheap DB hammer.
const CACHE_MS = 5_000;
let cached: { at: number; body: object; status: number } | null = null;

export async function GET() {
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return NextResponse.json(cached.body, {
      status: cached.status,
      headers: { 'cache-control': 'no-store' },
    });
  }
  const checks: Record<string, 'ok' | 'degraded' | 'down' | 'stale' | 'unknown'> = {};
  const reasons: string[] = [];

  try {
    // One query proves the connection, the schema and the queue: the oldest job that
    // is due to run (run_after, so a backed-off retry is not "stale").
    const types = Object.keys(handlers);
    const [{ data, error }, dead] = await Promise.all([
      serviceClient()
        .from('jobs')
        .select('run_after')
        .eq('status', 'queued')
        // A job type with no handler here is never run by this app, so it cannot be "stale".
        .in('type', types)
        .order('run_after', { ascending: true })
        .limit(1),
      serviceClient()
        .from('jobs')
        .select('id', { count: 'exact' })
        .eq('status', 'dead')
        // A job cancelled on purpose (a removal, a void, a release, the budget) is not a failure.
        .or(NOT_CANCELLED_FILTER)
        .in('type', types)
        .gte('updated_at', new Date(Date.now() - DEAD_JOB_WINDOW_HOURS * 3_600_000).toISOString()),
    ]);
    if (error) throw error;
    if (dead.error) throw dead.error;
    checks.database = 'ok';
    const oldest = data?.[0]?.run_after;
    const ageMinutes = oldest ? (Date.now() - new Date(oldest).getTime()) / 60_000 : 0;
    checks.queue = ageMinutes > QUEUE_STALE_MINUTES ? 'stale' : 'ok';
    if (checks.queue === 'stale') {
      reasons.push(
        `oldest queued job is ${Math.floor(ageMinutes)} minutes old (limit ${QUEUE_STALE_MINUTES})`,
      );
      alert('queue_stalled', { source: 'health', oldestQueuedMinutes: Math.floor(ageMinutes) });
    }
    const deadCount = dead.count ?? 0;
    // Degraded, not unhealthy: one dead job must not turn monitoring red for a day. The
    // alert fires once per dead job, not once per poll.
    checks.deadJobs = deadCount > 0 ? 'degraded' : 'ok';
    if (deadCount > 0) {
      reasons.push(`${deadCount} job(s) went dead in the last ${DEAD_JOB_WINDOW_HOURS} hours`);
      const fresh: string[] = [];
      for (const row of (dead.data ?? []) as Array<{ id: string }>) {
        if (await claimOnce(`dead-job-alert:${row.id}`, 7 * 86_400)) fresh.push(row.id);
      }
      if (fresh.length > 0) {
        alert('job_dead', { source: 'health', deadJobs: deadCount, newDeadJobIds: fresh });
      }
    }
  } catch {
    checks.database = 'down';
    reasons.push('database unreachable');
  }

  // A real round trip (1s deadline), not just "are the env vars set".
  const redis = await pingRedis(REDIS_PING_MS);
  checks.redis = redis.status === 'ok' ? 'ok' : 'degraded';
  if (redis.status === 'down') {
    reasons.push('redis did not answer');
    alert('redis_degraded', { limit: 'health_ping', reason: 'unreachable', failedClosed: false });
  }

  // No enrich handler means no pitch is ever written (production on the mock model): the
  // app still works, with the template pitch, but that is a degraded product.
  checks.enrichment = 'enrich' in handlers ? 'ok' : 'degraded';

  // A mock model or search writes canned text: fine locally, never for real prospects. The
  // production build refuses mock models (scripts/check-env.ts); this makes any deploy that
  // still runs on one visible without taking the app down.
  const mocked = [
    ...PRODUCTION_MOCK_MODELS.filter((key) => env[key] === 'mock'),
    ...(env.SEARCH_PROVIDER === 'mock' ? ['SEARCH_PROVIDER'] : []),
  ];
  checks.models = mocked.length > 0 ? 'degraded' : 'ok';
  if (mocked.length > 0) reasons.push(`mock in use: ${mocked.join(', ')}`);

  // Chat on, but answered by the mock model: visitors would get canned replies.
  checks.chat = env.CHAT_ENABLED && env.MODEL_CHAT === 'mock' ? 'degraded' : 'ok';
  if (checks.chat === 'degraded') reasons.push('chat is enabled but MODEL_CHAT is "mock"');

  const search = await readSearchHealth(searchProbeTargets().map(({ provider }) => provider));
  checks.search = search.status;
  reasons.push(...search.reasons);

  const healthy = checks.database === 'ok' && checks.queue === 'ok';
  const body = {
    status: healthy ? (search.status === 'down' ? 'degraded' : 'ok') : 'unhealthy',
    checks,
    ...(reasons.length > 0 ? { reason: reasons.join('; '), reasons } : {}),
  };
  const status = healthy ? 200 : 503;
  cached = { at: Date.now(), body, status };

  return NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
