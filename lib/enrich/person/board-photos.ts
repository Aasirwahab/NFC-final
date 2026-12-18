import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { trustedPhotoUrl } from './apify';
import { personEnrichOn } from './flag';
import { canonicalProfileUrl, profileNameMatch } from './match';

type Lead = { id: string; linkedin_url: string | null; prospect_name: string | null };

/** Only pass the signed-in rep's active, non-erasing board sessions. No provider calls. */
export async function boardPhotos(
  userId: string,
  sessions: Lead[],
  issues = new Map<string, string>(),
) {
  const photos = new Map<string, string>();
  if (!personEnrichOn()) {
    for (const lead of sessions) if (lead.linkedin_url?.trim()) issues.set(lead.id, 'Lookups off');
    return photos;
  }
  for (const s of sessions)
    if (s.linkedin_url?.trim() && !canonicalProfileUrl(s.linkedin_url))
      issues.set(s.id, 'Check link');
  const leads = new Map(
    sessions.filter((s) => canonicalProfileUrl(s.linkedin_url)).map((s) => [s.id, s]),
  );
  const ids = [...leads.keys()];
  const deadline = AbortSignal.timeout(1800);
  for (let start = 0; start < ids.length; start += 100) {
    if (deadline.aborted) break;
    try {
      const { data, error } = await serviceClient()
        .from('lead_profile')
        .select(
          'session_id,url,status,removed_urls,profile_name,evidence,photo:facts->>photoUrl,sessions!inner(status,erasure_requested_at,user_id,linkedin_url,prospect_name)',
        )
        .eq('user_id', userId)
        .eq('sessions.user_id', userId)
        .eq('sessions.status', 'active')
        .is('sessions.erasure_requested_at', null)
        .in('session_id', ids.slice(start, start + 100))
        .abortSignal(deadline);
      if (error) continue;
      for (const id of ids.slice(start, start + 100)) issues.set(id, 'Not looked up');
      for (const row of data ?? []) {
        if (
          row.removed_urls?.includes(
            canonicalProfileUrl(leads.get(row.session_id)?.linkedin_url) ?? '',
          )
        ) {
          issues.delete(row.session_id);
          continue;
        }
        const lead = leads.get(row.session_id);
        if (
          !lead ||
          !row.sessions ||
          !row.url ||
          canonicalProfileUrl(lead.linkedin_url) !== row.url ||
          canonicalProfileUrl(row.sessions.linkedin_url) !== row.url
        )
          continue;
        issues.delete(row.session_id);
        if (row.status === 'error' || row.status === 'skipped')
          issues.set(row.session_id, 'Retry lookup');
        if (row.status === 'not_matched') issues.set(row.session_id, 'Check match');
        if (row.status && row.status !== 'done') continue;
        const matches = (name: string | null) =>
          name?.trim()
            ? profileNameMatch(name, row.profile_name) === 'exact'
            : row.evidence === 'profile URL matches';
        if (!matches(lead.prospect_name) || !matches(row.sessions.prospect_name)) {
          issues.set(row.session_id, 'Check match');
          continue;
        }
        const url = trustedPhotoUrl(row.photo);
        if (url) photos.set(row.session_id, url);
      }
    } catch {
      /* Optional pictures must never block event capture. */
    }
  }
  return photos;
}
