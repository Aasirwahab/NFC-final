import 'server-only';
import { serviceClient } from './service';

export type SharedDetails = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  company: string | null;
  note: string | null;
  cardCode: string | null;
  cardUnverified: boolean;
  createdAt: string;
};

/** Details visitors left on the rep's own cards, newest first. Scoped by owner. */
export async function listCardLeads(userId: string): Promise<SharedDetails[]> {
  const { data } = await serviceClient()
    .from('card_leads')
    .select(
      'id, name, email, phone, company, note, card_unverified, created_at, cards(code), sessions!card_leads_session_id_fkey(erasure_requested_at), source:sessions!card_leads_source_session_id_fkey(erasure_requested_at)',
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(200)
    .throwOnError();
  // A lead tied to a session with a pending removal is hidden with that session until it
  // is restored (or erased with it). Unlinked leads have no session and always show.
  return (data ?? [])
    .filter((row) => !row.sessions?.erasure_requested_at && !row.source?.erasure_requested_at)
    .map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      company: row.company,
      note: row.note,
      cardCode: row.cards?.code ?? null,
      cardUnverified: row.card_unverified,
      createdAt: row.created_at,
    }));
}

/** Deletes a rep-owned lead and cascades to its notification job. */
export async function deleteCardLead(userId: string, id: string): Promise<boolean> {
  const { data } = await serviceClient()
    .from('card_leads')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id')
    .throwOnError();
  return (data ?? []).length > 0;
}
