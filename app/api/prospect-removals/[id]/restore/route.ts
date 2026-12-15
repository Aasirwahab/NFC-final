import { fail, json, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { sameOrigin } from '@/lib/security/origin';

export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);

  const { data, error } = await serviceClient().rpc('restore_prospect_removal', {
    p_removal_id: id,
    p_user_id: rep.userId,
  });
  if (error) throw error;
  if (!data) return fail('not_found', 404);
  return json({ restored: true });
});
