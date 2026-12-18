import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { trustedPhotoUrl } from './apify';
import { personEnrichOn } from './flag';
import { canonicalProfileUrl, profileNameMatch } from './match';

type Lead = { id: string; linkedin_url: string | null; prospect_name: string | null };

/** Only pass the signed-in rep's active, non-erasing board sessions. No provider calls. */
export async function boardPhotos(userId: string, sessions: Lead[]) {
  const photos = new Map<string, string>();
  if (!personEnrichOn()) return photos;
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
          'session_id,url,profile_name,evidence,photo:facts->>photoUrl,sessions!inner(status,erasure_requested_at,user_id,linkedin_url,prospect_name)',
        )
        .eq('user_id', userId)
        .eq('sessions.user_id', userId)
        .eq('sessions.status', 'active')
        .is('sessions.erasure_requested_at', null)
        .eq('status', 'done')
        .in('session_id', ids.slice(start, start + 100))
        .abortSignal(deadline);
      if (error) continue;
      for (const row of data ?? []) {
        const lead = leads.get(row.session_id);
        if (
          !lead ||
          !row.sessions ||
          !row.url ||
          canonicalProfileUrl(lead.linkedin_url) !== row.url ||
          canonicalProfileUrl(row.sessions.linkedin_url) !== row.url
        )
          continue;
        const matches = (name: string | null) =>
          name?.trim()
            ? profileNameMatch(name, row.profile_name) === 'exact'
            : row.evidence === 'profile URL matches';
        if (!matches(lead.prospect_name) || !matches(row.sessions.prospect_name)) continue;
        const url = trustedPhotoUrl(row.photo);
        if (url) photos.set(row.session_id, url);
      }
    } catch {
      /* Optional pictures must never block event capture. */
    }
  }
  return photos;
}
