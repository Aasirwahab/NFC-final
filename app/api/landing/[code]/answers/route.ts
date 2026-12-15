import { fail, json, readJson } from '@/lib/api';
import { validateContactFormAnswers } from '@/lib/domain/contact-form';
import { normaliseProspectContact, prospectAnswersSchema } from '@/lib/domain/prospect-answers';
import {
  contactToken,
  contactTokenHash,
  noStore,
  prospectAnswerHash,
  prospectContactAccess,
  spendContactBucket,
  queueContactAlert,
} from '@/lib/landing/contact';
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

  if (resolved.screenQr && current.prospect_consent_at) return fail('answers_changed', 409);
  if (current.prospect_answer_token_hash && !owner) return fail('answers_given', 409);
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);
  const parsed = prospectAnswersSchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const first = rep.fullName.trim().split(/\s+/)[0] || rep.fullName;
  const validated = validateContactFormAnswers(rep.contactForm, parsed.data.answers, first);
  if (!validated.success) return fail('invalid_request', 400);

  // Charged only now: a post that fails validation never spends the card's quota.
  const limited = await spendContactBucket(code);
  if (limited) return limited;

  const contact = normaliseProspectContact(parsed.data.contact)!;
  // A portfolio share may have already set this proof cookie. Keep its hash
  // so full removal can find the visitor's earlier shares.
  const token = hash || resolved.screenQr ? null : contactToken();
  let query = db
    .from('sessions')
    .update({
      prospect_answer_token_hash: token ? contactTokenHash(token) : hash,
      prospect_submitted_email: contact.email,
      prospect_submitted_phone: contact.phone,
      prospect_form_answers: validated.answers.length ? validated.answers : null,
      prospect_consent_at: new Date().toISOString(),
    })
    .eq('id', session.id)
    .eq('user_id', session.user_id)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .eq('details_revision', session.details_revision)
    .not('details_completed_at', 'is', null);
  query =
    hash && owner
      ? query.eq('prospect_answer_token_hash', hash)
      : query.is('prospect_answer_token_hash', null);
  if (resolved.screenQr) query = query.is('prospect_consent_at', null);
  const { data: saved, error: saveError } = await query.select('id').maybeSingle();
  if (saveError) return fail('unavailable', 503);
  if (!saved) return fail('answers_changed', 409);
  if (token) setProspectCookie(cookieStore, 'prospect_answers', token, code);
  await queueContactAlert(session.id, session.user_id);
  return json({ saved: true }, noStore);
}
