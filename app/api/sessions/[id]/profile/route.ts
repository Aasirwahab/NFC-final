import { after } from 'next/server';
import { emailFinderOn, enqueueEmailFinder } from '@/lib/enrich/email/store';
import { kickWorkers } from '@/lib/jobs/kick';
import { fail, json, withRep } from '@/lib/api';
import {
  confirmLeadProfileName,
  removeLeadProfile,
  requeuePitchForProfile,
} from '@/lib/enrich/person/deps';
import { personEnrichOn } from '@/lib/enrich/person/flag';
import { isUuid } from '@/lib/domain/ids';
import { sameOrigin } from '@/lib/security/origin';

/**
 * POST /api/sessions/[id]/profile — "Yes, that's them" for a close LinkedIn name match (T-083).
 * Takes the profile's own spelling of the name from the stored row (never from the client) and
 * re-queues the pitch so it is rewritten with the profile. Owner only; 404 when lookups are off.
 */
export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  if (!personEnrichOn() || !isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const queueFinder: NonNullable<Parameters<typeof confirmLeadProfileName>[2]> = (confirmed) => {
    after(async () => {
      try {
        if (await enqueueEmailFinder(rep.userId, confirmed, true)) await kickWorkers();
      } catch {
        console.error(JSON.stringify({ event: 'email_finder_enqueue_failed', sessionId: id }));
      }
    });
  };
  const outcome = emailFinderOn()
    ? await confirmLeadProfileName(rep.userId, id, queueFinder)
    : await confirmLeadProfileName(rep.userId, id);
  if (outcome === 'not_found') return fail('not_found', 404);
  if (outcome === 'changed') {
    return fail('lead_changed', 409, { message: 'This lead changed, refresh and try again' });
  }
  const requeued = await requeuePitchForProfile(id, rep.userId);
  return json({ ok: true, requeued, name: outcome.confirmed });
});

/**
 * DELETE /api/sessions/[id]/profile — "Not them? Remove" (T-068). Drops the LinkedIn facts for
 * this lead, stops the same link being looked up again, and re-queues the pitch (the same
 * requeue_enrichment the retry button uses) so it is rewritten without them. Owner only.
 * The removal is what matters: if the pitch cannot be re-queued (no model, no details yet,
 * daily budget) the facts are still gone and the response says `requeued: false`.
 */
export const DELETE = withRep(
  async (rep, request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    // Not gated by PERSON_ENRICH_ENABLED: with lookups switched off the rep can still erase
    // facts that were stored earlier. Only the lookup, enqueue and read-for-pitch paths are gated.
    if (!isUuid(id)) return fail('not_found', 404);
    if (!sameOrigin(request)) return fail('forbidden', 403);
    if (!(await removeLeadProfile(rep.userId, id))) return fail('not_found', 404);

    // Rewrites the pitch without the facts, keeping the rep's style request. Only when the
    // plan step is on (nothing else reads the facts); a failure never undoes the removal.
    const requeued = await requeuePitchForProfile(id, rep.userId);
    return json({ ok: true, requeued });
  },
);
