import { fail, json, readJson } from '@/lib/api';
import { offeredChannels } from '@/lib/domain/followup-prefs';
import { requestCountry } from '@/lib/domain/prospect-requests';
import {
  captureAnswers,
  captureContact,
  captureMoreSchema,
  captureRefusal,
  captureSchema,
  saveProspectContact,
} from '@/lib/landing/capture';
import { CAPTURE_CONSENT_VERSION, preferenceChannels } from '@/lib/landing/capture-view';
import { noStore, prospectAnswerHash, prospectCaptureAccess } from '@/lib/landing/contact';

/**
 * The one-field capture. It fills the same columns as the details form (/answers), under the
 * same limits and the same browser proof, so the rep's lead, alert, export, follow-up and
 * "Remove my details" already know what to do with it.
 *
 *   POST  { contact, consent, consentVersion }   the email or mobile
 *   PATCH { name?, company?, prefers? }          optional extras, from the same browser only
 *
 *   200 { saved: true }    409 details_needed: no lead here is known to be this visitor's, so
 *   the page shows the fuller form (/share)    409 answers_changed | consent_changed | not_ready
 *   400 answers_too_long | channel_not_offered | invalid_request
 */
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ code: string }> };
const isJson = (request: Request) =>
  Boolean(request.headers.get('content-type')?.startsWith('application/json'));

export async function POST(request: Request, context: Context) {
  const access = await prospectCaptureAccess((await context.params).code);
  if (access instanceof Response) return access;
  const { rep, target } = access;

  if (!isJson(request)) return fail('invalid_request', 400);
  const { consentVersion, ...body } = ((await readJson(request)) ?? {}) as Record<string, unknown>;
  if (consentVersion !== CAPTURE_CONSENT_VERSION) return fail('consent_changed', 409);
  const parsed = captureSchema.safeParse(body);
  const contact =
    parsed.success &&
    captureContact(
      parsed.data.contact,
      requestCountry(request.headers.get('accept-language'), rep.timezone),
    );
  if (!contact) return fail('invalid_request', 400);
  if (!target) return fail('details_needed', 409);

  const refused = await saveProspectContact(
    { ...access, sessionId: target.sessionId, ownerId: target.ownerId },
    {
      contact,
      answers: [],
      consentVersion: CAPTURE_CONSENT_VERSION,
      source: target.portfolio ? 'portfolio' : 'prospect_page',
    },
  );
  return refused ?? json({ saved: true }, noStore);
}

export async function PATCH(request: Request, context: Context) {
  const access = await prospectCaptureAccess((await context.params).code);
  if (access instanceof Response) return access;
  const { code, cookieStore, db, rep, screenQr, target } = access;

  if (!isJson(request)) return fail('invalid_request', 400);
  const parsed = captureMoreSchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const hash =
    target && prospectAnswerHash(code, screenQr ? target.sessionId : undefined, cookieStore);
  if (!target || !hash) return fail('not_found', 404);

  // One of the rep's own channels. The database checks it against the contact actually saved.
  const { prefers } = parsed.data;
  const offered = offeredChannels(rep.followupPrefs);
  if (
    prefers &&
    !preferenceChannels('email', offered).includes(prefers) &&
    !preferenceChannels('phone', offered).includes(prefers)
  )
    return fail('channel_not_offered', 400);

  const { data, error } = await db.rpc('add_prospect_answers', {
    p_session_id: target.sessionId,
    p_user_id: target.ownerId,
    p_answer_token_hash: hash,
    p_screen: screenQr,
    p_answers: captureAnswers(parsed.data),
    p_channel: prefers ?? null,
  });
  if (error || !data) return fail('unavailable', 503);
  return captureRefusal(data) ?? json({ saved: true }, noStore);
}
