import { z } from 'zod';
import { fail, json, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { sameOrigin } from '@/lib/security/origin';

export const POST = withRep(
  async (
    rep,
    request,
    context: {
      params: Promise<{ id: string; requestId: string }>;
    },
  ) => {
    if (!sameOrigin(request)) return fail('forbidden', 403);
    const parsed = z.object({ id: z.uuid(), requestId: z.uuid() }).safeParse(await context.params);
    if (!parsed.success) return fail('request_not_found', 404);
    const { data, error } = await serviceClient().rpc('mark_prospect_request_done', {
      p_session_id: parsed.data.id,
      p_request_id: parsed.data.requestId,
      p_user_id: rep.userId,
    });
    if (error) throw new Error(`mark_prospect_request_done failed: ${error.message}`);
    if (!data) return fail('request_not_found', 404);
    return json({ ok: true });
  },
);
