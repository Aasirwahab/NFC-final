import { after } from 'next/server';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { personEnrichOn } from '@/lib/enrich/person/flag';
import { canonicalProfileUrl, isSafeProfileUrl } from '@/lib/enrich/person/match';
import { kickWorkers } from '@/lib/jobs/kick';
import { sameOrigin } from '@/lib/security/origin';
import { checkRateLimit } from '@/lib/security/rate-limit';

export const POST = withRep(async (rep, request, context: { params: Promise<{ id: string }> }) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!personEnrichOn()) return fail('profile_disabled', 503);
  const parsed = z
    .object({ expected: z.string().max(300) })
    .strict()
    .safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const limit = await checkRateLimit('lookup', rep.userId);
  if (!limit.allowed) return fail('rate_limited', 429);
  const db = serviceClient();
  const { data: session, error } = await db
    .from('sessions')
    .select('linkedin_url')
    .eq('user_id', rep.userId)
    .eq('id', id)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .maybeSingle();
  if (error) return fail('lookup_unavailable', 503);
  if (!session) return fail('not_found', 404);
  const url = canonicalProfileUrl(session.linkedin_url);
  if (!url || !isSafeProfileUrl(url) || url !== parsed.data.expected)
    return fail('lead_changed', 409);
  // The locked RPC rechecks ownership and URL, enforces cooldown and refuses removed profiles.
  const result = await db.rpc('retry_profile_fetch', {
    p_user_id: rep.userId,
    p_session_id: id,
    p_url: url,
  });
  if (result.error) return fail('lookup_unavailable', 503);
  if (!result.data) return fail('not_retryable', 409);
  after(async () => {
    try {
      await kickWorkers();
    } catch {
      console.warn('Profile job queued for the scheduled worker.');
    }
  });
  return json({ queued: true }, { status: 202 });
});
