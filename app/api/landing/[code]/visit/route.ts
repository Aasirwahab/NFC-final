import { fail, json } from '@/lib/api';
import { isNonHumanAgent } from '@/lib/domain/bots';
import { setProspectCookie } from '@/lib/landing/cookies';
import {
  contactToken,
  contactTokenHash,
  noStore,
  prospectVisitAccess,
} from '@/lib/landing/contact';
import { sameOrigin } from '@/lib/security/origin';

/**
 * POST /api/landing/[code]/visit: the card page calls this once it is open in a browser.
 *
 * The first browser to open a physical card's page gets a private HttpOnly token, scoped
 * to this card's API path; only its hash is stored. "Remove my details" accepts it as
 * proof, so a prospect who never filled in anything can still remove the record the rep
 * made about them. Because that token can delete the record, it is hard to claim:
 *
 *   - the request must come from this app's own origin (a script on another site, or a
 *     bare curl, has none);
 *   - a crawler, link unfurler, monitor or empty user agent never gets one;
 *   - a signed-in rep or staff browser never gets one, whoever owns the card;
 *   - only within VISIT_WINDOW_MS of the card's first prospect view (or, if no human has
 *     viewed it, of registration). A rep hands a card over and the prospect opens it
 *     that day or that weekend; 72 hours covers a Friday event opened on Monday morning
 *     while a code found a week later cannot claim a record that was never anyone's.
 *
 * Answers are the same whether or not a token was issued: the token is never in the body.
 * A removal is always visible to the rep (see /remove), so a claimed token is not silent.
 */
export const dynamic = 'force-dynamic';

const VISIT_WINDOW_MS = 72 * 60 * 60 * 1000;

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const access = await prospectVisitAccess((await context.params).code);
  if (access instanceof Response) return access;
  const { code, rep, cookieStore, db, sessionId, screenQr, leadPage } = access;
  // A Phone Card has its own screen cookie as proof.
  if (
    screenQr ||
    rep ||
    isNonHumanAgent(request.headers.get('user-agent')) ||
    contactTokenHash(cookieStore.get('prospect_visit')?.value)
  ) {
    return json({ ok: true }, noStore);
  }

  const { data: session, error: readError } = await db
    .from('sessions')
    .select('user_id, registered_at, first_viewed_at, prospect_visit_token_hash')
    .eq('id', sessionId)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .maybeSingle();
  if (readError || !session || session.prospect_visit_token_hash) {
    return json({ ok: true }, noStore);
  }
  const anchor = Date.parse(session.first_viewed_at ?? session.registered_at);
  if (!leadPage && (!Number.isFinite(anchor) || Date.now() - anchor > VISIT_WINDOW_MS)) {
    return json({ ok: true }, noStore);
  }

  const token = contactToken();
  const { data, error } = await db
    .from('sessions')
    .update({ prospect_visit_token_hash: contactTokenHash(token) })
    .eq('id', sessionId)
    .eq('user_id', session.user_id)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .is('prospect_visit_token_hash', null)
    .select('id')
    .maybeSingle();
  if (!error && data) setProspectCookie(cookieStore, 'prospect_visit', token, code);
  return json({ ok: true }, noStore);
}
