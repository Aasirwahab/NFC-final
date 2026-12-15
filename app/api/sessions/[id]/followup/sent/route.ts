import { fail, json, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { sameOrigin } from '@/lib/security/origin';

/** POST /api/sessions/[id]/followup/sent — the rep sent the draft by hand (§19.3). */
export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const { data, error } = await serviceClient().rpc('mark_followup_sent', {
    p_session_id: id,
    p_user_id: rep.userId,
  });
  // The follow-up already has an outcome (a booking, a reply): nothing left to mark sent.
  if (error?.message?.includes('followup_closed')) return fail('followup_closed', 409);
  if (error) throw new Error(`mark_followup_sent failed: ${error.message}`);
  if (!data) return fail('followup_not_found', 404);
  return json({ ok: true });
});
