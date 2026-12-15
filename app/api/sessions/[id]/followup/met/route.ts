import { fail, json, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { sameOrigin } from '@/lib/security/origin';

/**
 * POST /api/sessions/[id]/followup/met — the rep met them and has nothing to send. Closes the
 * follow-up without marking anything sent.
 */
export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const { data, error } = await serviceClient().rpc('mark_met_in_person', {
    p_session_id: id,
    p_user_id: rep.userId,
  });
  if (error?.message?.includes('followup_closed')) return fail('followup_closed', 409);
  if (error) throw new Error(`mark_met_in_person failed: ${error.message}`);
  if (!data) return fail('session_not_found', 404);
  return json({ ok: true });
});
