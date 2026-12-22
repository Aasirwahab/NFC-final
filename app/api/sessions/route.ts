import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { isUuid } from '@/lib/domain/ids';
import { listSessions } from '@/lib/db/rep';
import { serviceClient } from '@/lib/db/service';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';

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

const createRequest = z.object({
  session_id: z.uuid(),
  captured_at: z.iso.datetime({ offset: true }).optional(),
});

export const POST = withRep(async (rep, request) => {
  const owner = request.headers.get(OFFLINE_OWNER_HEADER);
  if (owner !== null && owner !== rep.userId) return fail('sign_in', 401);
  const parsed = createRequest.safeParse(await readJson(request));
  if (!parsed.success) {
    return fail('invalid_request', owner === null ? 400 : 422);
  }

  const { session_id, captured_at } = parsed.data;
  const captureTime = captured_at === undefined ? null : new Date(captured_at);
  if (captureTime && !Number.isFinite(captureTime.getTime()))
    return fail('invalid_captured_at', 422);

  const db = serviceClient();
  const create = () =>
    db.rpc('create_rep_lead', {
      p_session_id: session_id,
      p_rep_id: rep.userId,
      ...(captureTime && { p_captured_at: captureTime.toISOString() }),
    });
  let result = await create();
  if (result.error?.code === '40001' && result.error.message === 'session_card_changed') {
    result = await create();
  }
  const { data, error } = result;
  if (error?.code === 'P5A01') return fail('lead_deleted', 410);
  if (error?.code === 'P5A02') return fail('lead_conflict', 409);
  if (error?.code === 'P5A04') return fail('invalid_captured_at', 422);
  if (error?.code === '42501') return fail('sign_in', 401);
  if (error) throw new Error(`create_rep_lead failed: ${error.message}`);
  return json({ id: data });
});
