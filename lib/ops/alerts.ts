import 'server-only';
import { serviceClient } from '@/lib/db/service';
import type { Json } from '@/lib/db/types';

/** The server-only read/write side of the staff alerts card (table: staff_alerts). */

export type StaffAlert = {
  id: number;
  event: string;
  count: number;
  last_seen: string;
  details: Json;
};

export async function listOpenAlerts(): Promise<StaffAlert[]> {
  const { data, error } = await serviceClient()
    .from('staff_alerts')
    .select('id, event, count, last_seen, details')
    .is('resolved_at', null)
    .order('last_seen', { ascending: false })
    .limit(50);
  // The card is a convenience: a failed read must not take the whole console down.
  return error ? [] : (data ?? []);
}

export type ResolveResult = 'resolved' | 'already' | 'failed';

export async function resolveAlert(id: number, by: string): Promise<ResolveResult> {
  const { data, error } = await serviceClient()
    .from('staff_alerts')
    .update({ resolved_at: new Date().toISOString(), resolved_by: by })
    .eq('id', id)
    .is('resolved_at', null)
    .select('id');
  if (error) {
    console.error(JSON.stringify({ event: 'alert_resolve_failed', alertId: id, code: error.code }));
    return 'failed';
  }
  return data?.length ? 'resolved' : 'already';
}

const DESCRIPTIONS: Record<string, string> = {
  job_dead: 'A background job failed for good and will not retry.',
  queue_stalled: 'The job queue has stopped moving.',
  daily_budget_exhausted: 'A daily spend limit was reached; the feature is paused until tomorrow.',
  budget_limiter_unavailable: 'The spend limiter could not be reached.',
  redis_degraded: 'The rate-limit store (Redis) is failing.',
  retention_purge_stale: 'The data-retention purge has not run when it should have.',
  contact_alert_enqueue_failed: 'A contact-form alert could not be queued.',
  search_unavailable: 'Web search is failing for one provider (key, credit or outage).',
  search_all_down: 'Web search is down: every provider failed, so research finds no sites.',
  apify_unavailable: 'The LinkedIn profile lookup (Apify) is failing, so About them stays empty.',
  ai_provider_unavailable:
    'The AI provider is failing (key, credit or outage): pitches and chat are affected.',
  pitch_v13_cap_reached:
    'A pitch-writing call limit was reached (or its counter is down); those leads fall back to the older, simpler pitch path.',
};

export function describeAlert(event: string): string {
  return DESCRIPTIONS[event] ?? 'A system problem was logged. Check the log for this event.';
}
