import { fail, json, readJson } from '@/lib/api';
import { validateContactFormAnswers } from '@/lib/domain/contact-form';
import { normaliseProspectContact, prospectAnswersSchema } from '@/lib/domain/prospect-answers';
import { saveProspectContact } from '@/lib/landing/capture';
import { DETAILS_FORM_CONSENT_VERSION } from '@/lib/landing/capture-view';
import { noStore, prospectAnswerHash, prospectContactAccess } from '@/lib/landing/contact';
import { setProspectCookie } from '@/lib/landing/cookies';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ code: string }> };

export const GET = (request: Request, context: Context) => answers(request, context, false);
export const POST = (request: Request, context: Context) => answers(request, context, true);

/** Only the original browser may update its submission. */
async function answers(request: Request, context: Context, write: boolean) {
  const access = await prospectContactAccess((await context.params).code);
  if (access instanceof Response) return access;
  const { resolved, cookieStore, db } = access;
  const { session, rep, code } = resolved;
  if (!rep.contactForm.enabled) return fail('not_ready', 409);

  const hash = prospectAnswerHash(code, resolved.screenQr ? session.id : undefined, cookieStore);
  if (!write && !hash) return json({ saved: false }, noStore);
  const { data: current, error } = await db
    .from('sessions')
    .select('prospect_answer_token_hash, prospect_consent_at')
    .eq('id', session.id)
    .eq('user_id', session.user_id)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .maybeSingle();
  if (error) return fail('unavailable', 503);
  if (!current) return fail('not_found', 404);
  const owner = Boolean(hash && hash === current.prospect_answer_token_hash);
  // A validated cookie from before the 12-month lifetime is renewed to it.
  if (owner && !resolved.screenQr)
    setProspectCookie(
      cookieStore,
      'prospect_answers',
      cookieStore.get('prospect_answers')!.value,
      code,
    );
  if (!write) return json({ saved: owner && Boolean(current.prospect_consent_at) }, noStore);

  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);
  const parsed = prospectAnswersSchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const first = rep.fullName.trim().split(/\s+/)[0] || rep.fullName;
  const validated = validateContactFormAnswers(rep.contactForm, parsed.data.answers, first);
  if (!validated.success) return fail('invalid_request', 400);

  // details_needed (409): this lead is not known to be this visitor's. The page then offers the
  // fuller form, which saves them as a contact of their own.
  const refused = await saveProspectContact(
    {
      code,
      cookieStore,
      db,
      screenQr: Boolean(resolved.screenQr),
      sessionId: session.id,
      ownerId: session.user_id,
    },
    {
      contact: normaliseProspectContact(parsed.data.contact)!,
      answers: validated.answers,
      consentVersion: DETAILS_FORM_CONSENT_VERSION,
      source: 'details_form',
      detailsRevision: session.details_revision,
    },
  );
  if (refused) return refused;
  return json({ saved: true }, noStore);
}
