import 'server-only';
import { alertDedupKey } from '@/lib/alert';
import { env } from '@/lib/env';
import { emailConfigured, sendEmail } from '@/lib/email/mailer';
import { claimOnce, releaseOnce } from '@/lib/security/once';

/**
 * Emails STAFF_EMAILS about the alerts that mean "the product is not working right now".
 * Throttled to one email per event type per hour: a stuck queue alerts every minute from
 * cron, and an inbox full of identical emails is just as good as no alert.
 *
 * The throttle is Redis (shared across instances), with a per-instance memory guard in
 * front so a Redis outage, which is itself one of these events, cannot turn into a flood.
 * Nothing here may throw: it runs after the log line has already been written.
 */

export const EMAILED_EVENTS = [
  'job_dead',
  'queue_stalled',
  'daily_budget_exhausted',
  'redis_degraded',
  'retention_purge_stale',
  'pitch_v13_cap_reached',
  'search_unavailable',
  'search_all_down',
  'apify_unavailable',
  'ai_provider_unavailable',
  'server_crash',
  'browser_crash',
] as const;

/** Plain subject for the search alerts so staff know what to fix without opening the email. */
function subjectFor(event: string, details: Record<string, unknown>): string {
  if (event === 'search_unavailable') {
    return `INSIGNAR: web search is failing (${String(details.provider)}, ${String(details.status ?? details.reason)})`;
  }
  if (event === 'search_all_down') return 'INSIGNAR: web search is down (every provider failed)';
  if (event === 'apify_unavailable') return 'INSIGNAR: profile lookup is failing';
  if (event === 'ai_provider_unavailable') return 'INSIGNAR: AI provider is failing';
  return `[INSIGNAR alert] ${event}`;
}

const THROTTLE_SECONDS = 3600;
const lastSent = new Map<string, number>();
/** Which limits failed since the last redis_degraded email, so a throttled one is not lost. */
const failedLimits = new Set<string>();

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function notifyStaff(
  event: string,
  details: Record<string, unknown>,
): Promise<'sent' | 'throttled' | 'skipped'> {
  try {
    if (!(EMAILED_EVENTS as readonly string[]).includes(event)) return 'skipped';
    if (!emailConfigured() || env.STAFF_EMAILS.length === 0) return 'skipped';

    if (event === 'redis_degraded' && typeof details.limit === 'string') {
      failedLimits.add(details.limit);
    }

    const scope =
      event === 'search_unavailable' ? `${event}:${alertDedupKey(event, details)}` : event;
    const dedupe = `alert-email:${scope}`;
    const now = Date.now();
    if (now - (lastSent.get(scope) ?? 0) < THROTTLE_SECONDS * 1000) return 'throttled';
    lastSent.set(scope, now);
    if (!(await claimOnce(dedupe, THROTTLE_SECONDS))) return 'throttled';

    const when = new Date(now).toISOString();
    const limits = event === 'redis_degraded' ? [...failedLimits].sort() : [];
    const body = JSON.stringify(limits.length > 0 ? { ...details, limits } : details, null, 2);
    const hour = Math.floor(now / (THROTTLE_SECONDS * 1000));
    try {
      await Promise.all(
        env.STAFF_EMAILS.map((to) =>
          sendEmail({
            to,
            subject: subjectFor(event, details),
            text: `${event} at ${when}\n\n${body}\n\nAt most one email for this alert per hour; the log has every occurrence.`,
            html: `<p><strong>${escapeHtml(event)}</strong> at ${when}</p><pre>${escapeHtml(body)}</pre><p>At most one email for this alert per hour; the log has every occurrence.</p>`,
            idempotencyKey: `alert-${scope}-${hour}-${to}`,
          }),
        ),
      );
    } catch (error) {
      // Nothing went out: give the hour back so the next occurrence retries.
      lastSent.delete(scope);
      await releaseOnce(dedupe);
      throw error;
    }
    if (event === 'redis_degraded') failedLimits.clear();
    return 'sent';
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'alert_email_failed',
        alert: event,
        error:
          event === 'search_unavailable'
            ? 'delivery_failed'
            : error instanceof Error
              ? error.message
              : String(error),
      }),
    );
    return 'skipped';
  }
}
