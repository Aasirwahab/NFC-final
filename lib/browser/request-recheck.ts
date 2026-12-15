import type { RepRequest } from '@/lib/db/requests';
import { apiGet } from '@/lib/http/client';

/**
 * A cached row is not permission to open someone's contact. Before the rep acts, read the
 * session's open requests again: the exact request (same id, channel and contact) must still be
 * open, on a session that is still the rep's, active and not pending removal (the server list
 * only returns those). Null means it changed or was cancelled. Throws if the check itself failed.
 */
export async function recheckRequest(
  expected: Pick<RepRequest, 'id' | 'sessionId' | 'channel' | 'contact'>,
): Promise<RepRequest | null> {
  const current = await apiGet<{ requests: RepRequest[] }>(
    `/api/requests?contact=${encodeURIComponent(expected.sessionId)}`,
  );
  const fresh = current.requests.find((request) => request.id === expected.id);
  return fresh && fresh.channel === expected.channel && fresh.contact === expected.contact
    ? fresh
    : null;
}
