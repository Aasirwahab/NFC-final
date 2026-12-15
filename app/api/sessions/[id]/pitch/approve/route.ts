import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { liveRepSession } from '@/lib/db/rep';
import { hasConversation } from '@/lib/domain/pitch';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';

/**
 * The rep approves (or withdraws approval of) the current pitch. Only matters
 * when the rep turned on "Review before it goes live" in Setup: until then a
 * prospect sees the warm pending page (lib/domain/render-state.ts).
 *
 *   POST { approved: boolean }  200 { approvedAt } | 404
 */

type Context = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  approved: z.boolean(),
  /** details_revision of the pitch the rep was shown. */
  seenRevision: z.number().int().nonnegative().optional(),
  /** The finished state the rep was shown: the AI pitch, or the template after failure. */
  seenStatus: z.enum(['completed', 'failed']).optional(),
});

export const POST = withRep(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);

  if (parsed.data.approved) {
    const session = await liveRepSession(rep.userId, id);
    if (!session) return fail('session_not_found', 404);
    if (!hasConversation(session)) return fail('details_missing', 409);
  }

  const { data, error } = await serviceClient().rpc('approve_pitch', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_approved: parsed.data.approved,
    p_seen_revision: parsed.data.seenRevision ?? null,
    p_seen_status: parsed.data.seenStatus ?? null,
  });
  if (error) {
    if (error.message === 'card_required')
      return fail('card_required', 409, { message: 'Connect a card to share.' });
    if ((error.message ?? '').includes('pitch_changed')) return fail('pitch_changed', 409);
    if ((error.message ?? '').includes('session_not_found')) return fail('session_not_found', 404);
    throw new Error(`approve_pitch failed: ${error.message}`);
  }

  return json({ approvedAt: data?.pitch_approved_at ?? null });
});
