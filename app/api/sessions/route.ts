import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { isUuid } from '@/lib/domain/ids';
import { listSessions } from '@/lib/db/rep';
import { serviceClient } from '@/lib/db/service';

/**
 * GET /api/sessions — the dashboard list (spec §15.2).
 *
 * Filter by event, enrichment status, and tapped / not tapped. The last one is
 * what surfaces the prospects who never came back, which is the input to the
 * no-tap follow-up (§19.3).
 */
export const GET = withRep(async (rep, request) => {
  const params = new URL(request.url).searchParams;
  const event = params.get('event');
  if (event !== null && !isUuid(event)) return fail('invalid_request', 400);
  const tapped = params.get('tapped');

  const sessions = await listSessions(rep.userId, {
    eventId: event ?? undefined,
    tapped: tapped === 'true' ? true : tapped === 'false' ? false : undefined,
  });

  return json({ sessions });
});

export const POST = withRep(async (rep, request) => {
  const parsed = z.object({ session_id: z.uuid() }).safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);

  const { data, error } = await serviceClient().rpc('create_rep_lead', {
    p_session_id: parsed.data.session_id,
    p_rep_id: rep.userId,
  });
  if (error) throw new Error(`create_card_free_lead failed: ${error.message}`);
  return json({ id: data });
});
