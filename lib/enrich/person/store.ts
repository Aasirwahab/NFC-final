import 'server-only';
import type { Row } from '@/lib/db/types';
import { serviceClient } from '@/lib/db/service';
import { personEnrichOn } from './flag';
import { formatPersonFacts } from './format';
import { canonicalProfileUrl, profileNameMatch } from './match';
import { factsSchema, type PersonFacts } from './types';

export { formatPersonFacts };

export { canonicalProfileUrl } from './match';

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
      .select('url, status, facts, fetched_at, profile_name, evidence')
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
  const urlOnly = !session.prospect_name?.trim() && row.evidence === 'profile URL matches';
  if (match === 'different' && !urlOnly) return null;
  const parsed = factsSchema.safeParse(row.facts);
  return parsed.success
    ? {
        facts: parsed.data,
        fetchedAt: row.fetched_at,
        usedForPitch: match === 'exact' || urlOnly,
        profileName: row.profile_name,
        url: row.url,
      }
    : null;
}

/** True when a finished lookup of the lead's saved link shows a name that is not clearly theirs. */
export async function linkedinDoubted(
  session: Pick<Row<'sessions'>, 'id' | 'linkedin_url' | 'prospect_name'>,
): Promise<boolean> {
  if (!personEnrichOn()) return false;
  const { data: row, error } = await serviceClient()
    .from('lead_profile')
    .select('url, status, profile_name')
    .eq('session_id', session.id)
    .maybeSingle();
  if (error) throw new Error(`lead profile read failed: ${error.code}`);
  return Boolean(
    row?.status === 'done' &&
    row.profile_name &&
    session.prospect_name?.trim() &&
    canonicalProfileUrl(session.linkedin_url) === row.url &&
    profileNameMatch(session.prospect_name, row.profile_name) !== 'exact',
  );
}

/**
 * The professional facts for a lead, as short sentences for the pitch plan
 * (Brief.personFacts). Empty when the feature is off, nothing matched, or the rep removed it.
 */
export async function personFactsFor(sessionId: string): Promise<string[]> {
  const found = await loadLeadFacts(sessionId);
  return found?.usedForPitch ? formatPersonFacts(found.facts) : [];
}
