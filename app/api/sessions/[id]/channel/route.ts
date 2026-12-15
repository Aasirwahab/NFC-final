import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { requestChannels } from '@/lib/domain/prospect-requests-view';
import { sameOrigin } from '@/lib/security/origin';

/**
 * POST /api/sessions/[id]/channel { channel } — the rep's "Reach by" choice for this one lead.
 * Null clears it. Cookie-authenticated, so a request from another origin is refused; the database
 * function refuses a session that is not the rep's, not active, or pending removal.
 */
const bodySchema = z.object({ channel: z.enum(requestChannels).nullable() }).strict();

export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);

  const { data, error } = await serviceClient().rpc('set_preferred_channel', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_channel: parsed.data.channel,
  });
  if (error) throw new Error(`set_preferred_channel failed: ${error.message}`);
  if (!data) return fail('session_not_found', 404);
  return json({ ok: true });
});
