import { after } from 'next/server';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { enrichmentDisabled } from '@/lib/ai/models';
import { spendDailyBudget } from '@/lib/security/budget';
import { CONVERSATION_REQUIRED, hasConversation } from '@/lib/domain/pitch';
import { liveRepSession } from '@/lib/db/rep';
import { serviceClient } from '@/lib/db/service';
import { kickWorkers } from '@/lib/jobs/kick';

/**
 * POST /api/sessions/[id]/re-enrich — manual retry (spec §15.2).
 *
 * For a session whose enrichment failed, or to regenerate after the rep changed
 * their business profile. requeue_enrichment bumps the details revision, so a
 * run already in flight commits `stale` and restarts rather than overwriting the
 * newer request.
 */
const bodySchema = z.object({ guidance: z.string().trim().max(200).optional() });

export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  // Optional body: a short style request for the next draft. No body regenerates as before.
  const raw = await readJson(request);
  const parsed = bodySchema.safeParse(raw ?? {});
  if (!parsed.success) return fail('invalid_request', 400);

  // A malformed id must not spend the budget.
  if (!z.string().uuid().safeParse(id).success) return fail('invalid_request', 400);

  // No pitch model in production: the enrich handler is not registered, so a queued job
  // would never run and the page would wait on it for good. Same guard as the save route.
  if (enrichmentDisabled()) return fail('enrichment_disabled', 409);

  // A session pending removal (or voided, or not this rep's) spends no budget.
  const live = await liveRepSession(rep.userId, id);
  if (!live) return fail('session_not_found', 404);
  if (!live.details_completed_at || !hasConversation(live)) {
    return fail('details_missing', 409, {
      issues: [{ path: 'custom_problems', message: CONVERSATION_REQUIRED }],
    });
  }

  const over = await spendDailyBudget(rep.userId, 'enrichment');
  if (over) return over;

  const { data: session, error } = await serviceClient().rpc('requeue_enrichment', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_guidance: parsed.data.guidance ?? null,
  });

  if (error) {
    const message = error.message ?? '';
    if (message.includes('session_not_found')) return fail('session_not_found', 404);
    if (message.includes('details_missing')) return fail('details_missing', 409);
    throw new Error(`requeue_enrichment failed: ${message}`);
  }

  after(async () => {
    try {
      await kickWorkers();
    } catch (kickError) {
      console.error(
        JSON.stringify({
          event: 'kick_failed',
          sessionId: id,
          error: kickError instanceof Error ? kickError.message : String(kickError),
        }),
      );
    }
  });

  return json({ session });
});
