import 'server-only';
import { LEAD_IDENTITY_COLUMNS, leadLabel } from '@/lib/domain/lead-label';
import { serviceClient } from './service';
import type { BestTime, RequestChannel, RequestKind } from '@/lib/domain/prospect-requests-view';

export type RepRequest = {
  id: string;
  sessionId: string;
  kind: RequestKind;
  channel: RequestChannel;
  contact: string;
  bestTime: BestTime | null;
  prospectName: string | null;
  repFullName: string;
  businessName: string | null;
  eventName: string | null;
  pagePath: string;
  /** When the prospect asked (ISO). */
  createdAt: string;
};

/** Scope the parent before loading any recipient, even with the service role. */
export async function listProspectRequests(
  userId: string,
  sessionId?: string,
  eventId?: string,
): Promise<RepRequest[]> {
  const db = serviceClient();
  let query = db
    .from('sessions')
    .select(
      `id, prospect_name, prospect_company, ${LEAD_IDENTITY_COLUMNS},
       cards:cards!sessions_card_id_fkey(code), digital:cards!cards_lead_page_session_id_fkey(code),
       events(name), prospect_requests!inner(id, kind, channel, contact_value, best_time, created_at)`,
    )
    .eq('user_id', userId)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .eq('prospect_requests.status', 'open')
    .order('registered_at', { ascending: false });
  if (sessionId) query = query.eq('id', sessionId);
  if (eventId) query = query.eq('event_id', eventId);
  const { data: sessions } = await query.throwOnError();
  if (!sessions?.length) return [];
  const [{ data: profile }, { data: business }] = await Promise.all([
    db.from('profiles').select('full_name').eq('id', userId).maybeSingle().throwOnError(),
    db
      .from('business_profiles')
      .select('company_name')
      .eq('user_id', userId)
      .maybeSingle()
      .throwOnError(),
  ]);
  return sessions.flatMap((s) => {
    const card = s.cards ?? s.digital;
    if (!card) return [];
    return s.prospect_requests.map((r) => ({
      id: r.id,
      sessionId: s.id,
      kind: r.kind as RequestKind,
      channel: r.channel as RequestChannel,
      contact: r.contact_value,
      bestTime: r.best_time as BestTime | null,
      prospectName: leadLabel(s),
      repFullName: profile?.full_name?.trim() || 'the team',
      businessName: business?.company_name ?? null,
      eventName: s.events?.name ?? null,
      pagePath: `/c/${encodeURIComponent(card.code)}`,
      createdAt: r.created_at,
    }));
  });
}

export async function latestRequestStatus(userId: string, sessionId: string) {
  const { data } = await serviceClient()
    .from('prospect_requests')
    .select('status, kind, sessions!inner(user_id)')
    .eq('session_id', sessionId)
    .eq('sessions.user_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}
