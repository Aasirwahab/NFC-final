import 'server-only';
import { serviceClient } from './service';
import type { Offer } from '@/lib/landing/offer';

export async function ensureLeadPage(userId: string, sessionId: string): Promise<string | null> {
  const { data, error } = await serviceClient().rpc('ensure_lead_page', {
    p_user_id: userId,
    p_session_id: sessionId,
  });
  if (error) throw new Error('Could not open their page', { cause: error.code });
  return data;
}

export async function savedLeadPage(userId: string, sessionId: string) {
  const { data, error } = await serviceClient()
    .from('cards')
    .select('code, status, written_at, verified_at, screen_issued_at, prospect_details_removed')
    .eq('lead_page_session_id', sessionId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('Could not read their page', { cause: error.code });
  return data;
}

export async function leadFollowupOffer(userId: string, sessionId: string): Promise<Offer | null> {
  const { data, error } = await serviceClient().rpc('lead_followup_offer', {
    p_user_id: userId,
    p_session_id: sessionId,
  });
  if (error) throw new Error('Could not load the offer', { cause: error.code });
  return data as Offer | null;
}
