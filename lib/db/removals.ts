import 'server-only';
import { serviceClient } from './service';

export type ProspectRemoval = {
  id: string;
  removedAt: string;
  eventName: string | null;
  status: 'pending' | 'restored' | 'erased';
  /** Pending, inside the seven-day window and still tied to its session, so the rep may restore it. */
  restorable: boolean;
};

const NOTICE_DAYS = 14;

/**
 * Recent prospect removal notices, scoped to the owning rep. The dashboard shows
 * only the event, request time and status.
 */
export async function listProspectRemovals(userId: string): Promise<ProspectRemoval[]> {
  const since = new Date(Date.now() - NOTICE_DAYS * 86_400_000).toISOString();
  const { data } = await serviceClient()
    .from('prospect_removals')
    .select('id, removed_at, status, session_id, events(name), sessions(status)')
    .eq('user_id', userId)
    .gte('removed_at', since)
    .order('removed_at', { ascending: false })
    .limit(20)
    .throwOnError();
  return (data ?? []).map((row) => ({
    id: row.id,
    removedAt: row.removed_at,
    eventName: row.events?.name ?? null,
    status: row.status as ProspectRemoval['status'],
    // restore_prospect_removal needs the session, still active: a notice whose session is
    // gone or voided cannot be restored.
    restorable:
      row.status === 'pending' &&
      row.session_id !== null &&
      row.sessions?.status === 'active' &&
      Date.now() - Date.parse(row.removed_at) < 7 * 86_400_000,
  }));
}
