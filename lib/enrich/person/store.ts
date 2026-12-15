import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { personEnrichOn } from './flag';
import { formatPersonFacts } from './format';
import { isSafeProfileUrl, profileNameMatch } from './match';
import { factsSchema, type PersonFacts } from './types';

export { formatPersonFacts };

/** The lead's link in the form we store and cache: canonical and lower case. */
export function canonicalProfileUrl(raw: string | null | undefined): string | null {
  const slug = raw
    ?.trim()
    .toLowerCase()
    .match(
      /^https:\/\/(?:[a-z0-9._-]+\.)?linkedin\.com(?::[0-9]+)?\/in\/([a-z0-9_%-]+)\/?(?:[?#][\s\S]*)?$/,
    )?.[1];
  const url = `https://www.linkedin.com/in/${slug}`;
  return slug && isSafeProfileUrl(url) ? url : null;
}

/**
 * The facts to show for a lead, or null. Only a matched ("done") lookup of the lead's
 * CURRENT link and name, and never for a lead pending removal. Callers must already have proved the
 * session belongs to the signed-in rep (or is being read by the server for that rep's own
 * pitch); this reads with the service role.
 */
export async function loadLeadFacts(sessionId: string): Promise<{
  facts: PersonFacts;
  fetchedAt: string | null;
  usedForPitch: boolean;
  profileName: string | null;
  url: string;
} | null> {
  if (!personEnrichOn()) return null;
  const db = serviceClient();
  const [{ data: row, error }, { data: session, error: sError }] = await Promise.all([
    db
      .from('lead_profile')
      .select('url, status, facts, fetched_at, profile_name')
      .eq('session_id', sessionId)
      .maybeSingle(),
    db
      .from('sessions')
      .select('linkedin_url, status, erasure_requested_at, prospect_name')
      .eq('id', sessionId)
      .maybeSingle(),
  ]);
  if (error || sError) throw new Error(`lead profile read failed: ${(error ?? sError)?.code}`);
  if (!row || !session || row.status !== 'done') return null;
  if (session.status !== 'active' || session.erasure_requested_at) return null;
  if (canonicalProfileUrl(session.linkedin_url) !== row.url) return null;
  const match = profileNameMatch(session.prospect_name, row.profile_name);
  if (match === 'different') return null;
  const parsed = factsSchema.safeParse(row.facts);
  return parsed.success
    ? {
        facts: parsed.data,
        fetchedAt: row.fetched_at,
        usedForPitch: match === 'exact',
        profileName: row.profile_name,
        url: row.url,
      }
    : null;
}

/**
 * The professional facts for a lead, as short sentences for the pitch plan
 * (Brief.personFacts). Empty when the feature is off, nothing matched, or the rep removed it.
 */
export async function personFactsFor(sessionId: string): Promise<string[]> {
  const found = await loadLeadFacts(sessionId);
  return found?.usedForPitch ? formatPersonFacts(found.facts) : [];
}
