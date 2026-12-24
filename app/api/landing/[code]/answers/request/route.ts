import { pageContact } from '@/lib/landing/page-contact';
import { z } from 'zod';
import { fail, json, readJson } from '@/lib/api';
import {
  prospectRequestSchema,
  requestCountry,
  REQUEST_CONSENT_VERSION,
} from '@/lib/domain/prospect-requests';
import {
  contactToken,
  contactTokenHash,
  noStore,
  prospectAnswerHash,
  prospectContactAccess,
  queueContactAlert,
  spendContactBucket,
} from '@/lib/landing/contact';
import { offeredChannels } from '@/lib/domain/followup-prefs';
import { setProspectCookie } from '@/lib/landing/cookies';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ code: string }> };
const cancelSchema = z.object({ requestId: z.uuid() }).strict();
const requestColumns = 'id, kind, channel, best_time, status';

export const GET = (request: Request, context: Context) => handle(request, context, 'read');
export const POST = (request: Request, context: Context) => handle(request, context, 'write');
export const DELETE = (request: Request, context: Context) => handle(request, context, 'cancel');

async function handle(request: Request, context: Context, action: 'read' | 'write' | 'cancel') {
  const access = await prospectContactAccess((await context.params).code);
  if (access instanceof Response) return access;
  const { resolved, cookieStore, db } = access;
  const { session, code } = resolved;

  const tokenHash = contactTokenHash(cookieStore.get('prospect_requests')?.value);
  const answerHash = prospectAnswerHash(
    code,
    resolved.screenQr ? session.id : undefined,
    cookieStore,
  );
  if (action !== 'read' && !request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);

  if (action === 'write') {
    const country = requestCountry(request.headers.get('accept-language'), resolved.rep.timezone);
    // The form sends the consent version it showed. A page left open across a wording change
    // (or a client that sends none) is told to reload, before the quota or the database.
    const { consentVersion, ...body } = ((await readJson(request)) ?? {}) as Record<
      string,
      unknown
    >;
    if (consentVersion !== REQUEST_CONSENT_VERSION) return fail('consent_changed', 409);
    const parsed = prospectRequestSchema(country).safeParse(body);
    if (!parsed.success) return fail('invalid_request', 400);
    // Only the channels this rep has switched on (never Call while Phone is off).
    if (!(offeredChannels(resolved.rep.followupPrefs) as string[]).includes(parsed.data.channel))
      return fail('channel_not_offered', 400);
    // Charged only now: a post that fails validation never spends the card's quota.
    const limited = await spendContactBucket(code);
    if (limited) return limited;
    const token = tokenHash ? null : contactToken();
    const { data: saved, error } = await pageContact(
      db,
      cookieStore,
      { code, userId: session.user_id, sessionId: session.id, screen: Boolean(resolved.screenQr) },
      {
        ...parsed.data,
        consentVersion: REQUEST_CONSENT_VERSION,
        requestHash: tokenHash ?? contactTokenHash(token!)!,
      },
    );
    // The rep switched this channel off between the check above and the write.
    if (error?.message === 'channel_not_offered') return fail('channel_not_offered', 400);
    if (error?.code === 'P0001' || error?.code === 'P0002') {
      const code = ['request_given', 'request_not_ready', 'request_closed'].includes(error.message)
        ? error.message
        : 'request_changed';
      return fail(code, 409);
    }
    if (error || !saved) return fail('unavailable', 503);
    if (saved.status === 'separate') return json({ separate: true }, noStore);
    if (saved.status === 'details_needed') return fail('details_needed', 409);
    if (!saved.id) return fail('request_changed', 409);
    // Also renews a request cookie issued at the old, narrower path (answers/request).
    setProspectCookie(
      cookieStore,
      'prospect_requests',
      cookieStore.get('prospect_requests')?.value ?? token!,
      code,
    );
    await queueContactAlert(session.id, session.user_id);
    const { id, kind, channel, best_time, status } = saved;
    return json({ request: { id, kind, channel, best_time, status } }, noStore);
  }

  if (action === 'cancel') {
    const parsed = cancelSchema.safeParse(await readJson(request));
    if (!parsed.success) return fail('invalid_request', 400);
    if (!answerHash && !tokenHash) return fail('request_not_found', 404);

    const { data, error } = await db.rpc('withdraw_prospect_request', {
      p_session_id: session.id,
      p_request_id: parsed.data.requestId,
      p_requester_token_hash: tokenHash,
      p_answer_token_hash: answerHash,
    });
    if (error) return fail('unavailable', 503);
    if (!data?.id) return fail('request_not_found', 404);
    if (tokenHash === data.requester_token_hash) renewRequestCookie(cookieStore, code);
    const { id, kind, channel, best_time, status } = data;
    return json({ request: { id, kind, channel, best_time, status } }, noStore);
  }

  let answerOwner = false;
  if (answerHash) {
    const { data, error } = await db
      .from('sessions')
      .select('id')
      .eq('id', session.id)
      .eq('user_id', session.user_id)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .eq('prospect_answer_token_hash', answerHash)
      .maybeSingle();
    if (error) return fail('unavailable', 503);
    answerOwner = Boolean(data);
    // The session confirmed this cookie is the owner's: renew it to the 12-month lifetime.
    const answers = cookieStore.get('prospect_answers')?.value;
    if (answerOwner && answers && !resolved.screenQr)
      setProspectCookie(cookieStore, 'prospect_answers', answers, code);
  }
  if (!answerOwner && !tokenHash) return json({ request: null }, noStore);
  let query = db.from('prospect_requests').select(requestColumns).eq('session_id', session.id);
  if (!answerOwner) query = query.eq('requester_token_hash', tokenHash!);
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return fail('unavailable', 503);
  if (data && tokenHash && !answerOwner) renewRequestCookie(cookieStore, code);
  return json({ request: data }, noStore);
}

type Jar = Awaited<ReturnType<typeof import('next/headers').cookies>>;

/** A request cookie that matched a real request is reissued at the card's path (legacy path was narrower). */
function renewRequestCookie(jar: Jar, code: string) {
  const value = jar.get('prospect_requests')?.value;
  if (value) setProspectCookie(jar, 'prospect_requests', value, code);
}
