import { cookies, headers } from 'next/headers';
import { fail, json } from '@/lib/api';
import { mayOpenCard } from '@/lib/cards/screen-access';
import { DbReadError, readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { isUnverifiedSticker } from '@/lib/domain/render-state';
import { isLandingCode, normaliseCode } from '@/lib/domain/codes';
import { contactTokenHash, prospectAnswerHash } from '@/lib/landing/contact';
import { sameOrigin } from '@/lib/security/origin';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

/**
 * POST /api/landing/[code]/remove: "Remove my details", from the prospect page.
 *
 * Answers or Phone Card proof erases the session immediately. First-visit proof
 * hides the card and schedules erasure after seven days. A request cookie alone
 * can withdraw only the requests from that browser.
 *
 * The rep sees a notice on Today for a pending removal or erasure.
 * Same-origin only; limited to 5 an hour per card and IP, and 30 an hour per card.
 *
 *   200 { ok: true, removed, scope?: 'session' | 'pending' | 'request' | 'lead' }    403 forbidden    404 not_found    429 rate_limited
 */
export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const code = normaliseCode((await context.params).code);
  if (!isLandingCode(code)) return fail('not_found', 404);

  // Per card AND IP (one venue Wi-Fi is one IP for a room of prospects), with a per-card cap.
  const ip = clientIp(await headers());
  const [ipLimit, cardLimit] = await Promise.all([
    checkRateLimit('landingRemove', `card:${code}:ip:${ip}`),
    checkRateLimit('landingRemoveCard', `card:${code}`),
  ]);
  if (!ipLimit.allowed || !cardLimit.allowed) return fail('rate_limited', 429);

  const db = serviceClient();
  // A failed read must not look like "nothing to remove": answering ok without
  // deleting would tell the prospect their details are gone when they are not.
  let card, session;
  try {
    card = readOne(
      'remove card read',
      await db
        .from('cards')
        .select('id, status, written_at, verified_at, screen_issued_at, lead_page_session_id')
        .eq('code', code)
        .maybeSingle(),
    );
    session =
      card && !isUnverifiedSticker(card)
        ? readOne(
            'remove session read',
            await db
              .from('sessions')
              .select('id, user_id, prospect_answer_token_hash, prospect_visit_token_hash')
              .eq(
                card.lead_page_session_id ? 'id' : 'card_id',
                card.lead_page_session_id ?? card.id,
              )
              .eq('status', 'active')
              .maybeSingle(),
          )
        : null;
  } catch (error) {
    if (!(error instanceof DbReadError)) throw error;
    console.error(JSON.stringify({ event: 'prospect_remove_failed', error: error.message }));
    return fail('internal_error', 500);
  }

  // A written-but-unverified sticker is the neutral page: nothing here, same answer.
  // Knowing the code is not enough: the same proof the page uses is needed. Without it
  // nothing happens, and the answer is the same.
  const jar = await cookies();
  const hash = prospectAnswerHash(code, undefined, jar);
  let fullProof: 'screen' | 'answers' | 'first_visit' | null = null;
  if (card && session) {
    if (card.screen_issued_at)
      fullProof = (await mayOpenCard(card, code, session)) ? 'screen' : null;
    else if (hash && hash === session.prospect_answer_token_hash) fullProof = 'answers';
    else if (
      // The first browser to open the card holds this token (route /visit).
      session.prospect_visit_token_hash &&
      contactTokenHash(jar.get('prospect_visit')?.value) === session.prospect_visit_token_hash
    )
      fullProof = 'first_visit';
  }

  if (card && session && fullProof) {
    const pending = fullProof === 'first_visit';
    const { data, error } = await db.rpc('prospect_remove_session', {
      p_session_id: session.id,
      p_user_id: session.user_id,
      p_proof: fullProof,
      ...(pending && hash ? { p_visitor_token_hash: hash } : {}),
    });
    if (error) {
      console.error(JSON.stringify({ event: 'prospect_remove_failed', error: error.message }));
      return fail('internal_error', 500);
    }
    if (!data) return json({ ok: true, removed: false });
    // No personal data in the log: only that a prospect used the control, and how.
    console.info(
      JSON.stringify({
        event: pending ? 'prospect_erasure_requested' : 'prospect_removed_own_record',
        proof: fullProof,
      }),
    );
    return json({ ok: true, removed: true, scope: pending ? 'pending' : 'session' });
  }

  // Details left through the card's share form with no session proof (for example a card the
  // rep has not completed): the same cookie that saved them removes them.
  if (card && hash) {
    const { data: leads, error } = await db
      .from('card_leads')
      .delete()
      .eq('card_id', card.id)
      .eq('visitor_token_hash', hash)
      .select('id');
    if (error) {
      console.error(JSON.stringify({ event: 'prospect_remove_failed', error: error.message }));
      return fail('internal_error', 500);
    }
    if (leads && leads.length > 0) {
      console.info(JSON.stringify({ event: 'prospect_removed_own_record', proof: 'lead' }));
      // Only the visitor's own shared details went: the page (the rep's portfolio) stays.
      return json({ ok: true, removed: true, scope: 'lead' });
    }
  }

  // Only a request cookie: this caller's own request(s), not the session.
  const requestHash = contactTokenHash(jar.get('prospect_requests')?.value);
  if (card && session && !card.screen_issued_at && requestHash) {
    const { data, error } = await db
      .from('prospect_requests')
      .delete()
      .eq('session_id', session.id)
      .eq('requester_token_hash', requestHash)
      .select('id');
    if (error) {
      console.error(JSON.stringify({ event: 'prospect_remove_failed', error: error.message }));
      return fail('internal_error', 500);
    }
    if (data && data.length > 0) {
      jar.delete({ name: 'prospect_requests', path: `/api/landing/${code}` });
      jar.delete({ name: 'prospect_requests_seen', path: `/c/${code}` });
      // A cookie issued before the path was widened lives at the old, narrower path.
      jar.delete({ name: 'prospect_requests', path: `/api/landing/${code}/answers/request` });
      // The lead stays, so the rep's own history for it says what happened.
      await db.from('session_events').insert({
        session_id: session.id,
        type: 'prospect_removed_request',
      });
      console.error(JSON.stringify({ event: 'prospect_removed_own_request' }));
      return json({ ok: true, removed: true, scope: 'request' });
    }
  }

  // removed: false tells this browser only that it could not prove the record is its own,
  // so the page never claims an erasure that did not happen.
  return json({ ok: true, removed: false });
}
