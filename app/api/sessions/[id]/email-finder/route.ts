import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { emailFinderOn } from '@/lib/enrich/email/store';
import type { FinderSuggestion } from '@/lib/enrich/email/review';
import { sameOrigin } from '@/lib/security/origin';

type Context = { params: Promise<{ id: string }> };

export const GET = withRep(async (rep, _request, context: Context) => {
  const { id } = await context.params;
  if (!isUuid(id) || !emailFinderOn()) return fail('not_found', 404);
  const { data, error } = await serviceClient()
    .from('lead_email_finder')
    .select(
      'status, email, job_id, sessions!inner(status,user_id,erasure_requested_at,prospect_email,prospect_submitted_email,prospect_requests(channel),card_leads!card_leads_session_id_fkey(id)), jobs(status)',
    )
    .eq('session_id', id)
    .eq('user_id', rep.userId)
    .eq('sessions.user_id', rep.userId)
    .eq('sessions.status', 'active')
    .eq('sessions.prospect_requests.channel', 'email')
    .limit(1, { referencedTable: 'sessions.prospect_requests' })
    .limit(1, { referencedTable: 'sessions.card_leads' })
    .is('sessions.erasure_requested_at', null)
    .is('sessions.prospect_email', null)
    .is('sessions.prospect_submitted_email', null)
    .maybeSingle();
  if (error) throw new Error('Could not read finder suggestion');
  let suggestion: FinderSuggestion | null = null;
  if (
    data?.sessions?.prospect_requests.some((request) => request.channel === 'email') ||
    data?.sessions?.card_leads.length
  ) {
    return json({ suggestion }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if ((data?.status === 'found' || data?.status === 'accepted') && data.email && data.job_id) {
    suggestion = { status: data.status, email: data.email, jobId: data.job_id };
  } else if (data?.status === 'queued') {
    if (data.jobs?.status === 'dead') suggestion = { status: 'unavailable' };
    else if (data.jobs?.status === 'queued' || data.jobs?.status === 'running')
      suggestion = { status: 'looking' };
  } else if (data?.status === 'none') {
    suggestion = { status: 'none' };
  }
  return json({ suggestion }, { headers: { 'Cache-Control': 'no-store' } });
});

export const POST = withRep(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const body = z.object({ jobId: z.uuid(), use: z.boolean() }).safeParse(await readJson(request));
  if (!body.success) return fail('invalid_request', 400);
  if (body.data.use && !emailFinderOn()) return fail('not_found', 404);
  const { data, error } = await serviceClient().rpc('review_found_email', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_job_id: body.data.jobId,
    p_use: body.data.use,
  });
  if (error) throw new Error('Could not review finder suggestion');
  return data ? json({ ok: true }) : fail('lead_changed', 409);
});
