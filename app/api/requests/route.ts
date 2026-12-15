import { z } from 'zod';
import { fail, json, withRep } from '@/lib/api';
import { listProspectRequests } from '@/lib/db/requests';

export const dynamic = 'force-dynamic';
export const GET = withRep(async (rep, request) => {
  const { searchParams } = new URL(request.url);
  const sessionId = searchParams.get('contact') ?? undefined;
  const eventId = searchParams.get('event') ?? undefined;
  const id = z.uuid().optional();
  if (!id.safeParse(sessionId).success || !id.safeParse(eventId).success)
    return fail('not_found', 404);
  return json(
    { requests: await listProspectRequests(rep.userId, sessionId, eventId) },
    {
      headers: { 'cache-control': 'no-store' },
    },
  );
});
