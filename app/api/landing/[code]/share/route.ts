import { cookies } from 'next/headers';
import { pageContact } from '@/lib/landing/page-contact';
import { serviceClient } from '@/lib/db/service';
import { fail, json } from '@/lib/api';
import { normaliseCardLead, CARD_LEAD_CONSENT_VERSION } from '@/lib/domain/card-lead';
import { readBytesCapped } from '@/lib/http/body';
import {
  cardLeadAccess,
  cardLeadTarget,
  saveCardLead,
  saveScreenDetails,
} from '@/lib/landing/card-lead';
import { noStore } from '@/lib/landing/contact';

export const dynamic = 'force-dynamic';

/** A lead is a few short fields; anything bigger is not one. */
const MAX_BODY_BYTES = 4096;

/**
 * POST /api/landing/[code]/share: "Share your details" on a card's public portfolio
 * (T-030), and the fuller form for a visitor whose lead this page is not. The details go to the card's owner as a lead, with consent recorded.
 * Written-but-unverified stickers are accepted here too, and claim nothing.
 *
 * The body is checked (type, size, shape, honeypot) before any rate limit is spent.
 */
export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);
  const bytes = await readBytesCapped(request, MAX_BODY_BYTES);
  if (!bytes) return fail('too_large', 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return fail('invalid_request', 400);
  }
  const lead = normaliseCardLead(parsed);
  if (!lead) return fail('invalid_request', 400);

  const resolved = await cardLeadAccess((await context.params).code);
  if (resolved instanceof Response) return resolved;

  // A forwarded non-email request needed this fuller form. Even an empty
  // session without a visit token must stay separate from the new contact.
  if (new URL(request.url).searchParams.get('separate') === '1' && !resolved.screenQr) {
    const prospect = resolved.audience === 'prospect';
    const { data, error } = await pageContact(
      serviceClient(),
      await cookies(),
      {
        code: resolved.code,
        userId: prospect ? resolved.session.user_id : resolved.ownerId,
        sessionId: prospect ? resolved.session.id : resolved.sessionId,
        screen: false,
      },
      { contact: lead.email, consentVersion: CARD_LEAD_CONSENT_VERSION, separate: lead },
    );
    if (data?.status === 'gone') return fail('not_found', 404);
    if (error || data?.status !== 'separate') return fail('unavailable', 503);
    return json({ saved: true }, noStore);
  }

  let saved;
  if (resolved.audience === 'prospect' && resolved.screenQr) {
    saved = await saveScreenDetails(
      resolved.code,
      resolved.session.id,
      resolved.session.user_id,
      lead,
    );
  } else if (resolved.audience === 'owner' && resolved.screenQr) {
    if (!resolved.sessionId) return fail('not_found', 404);
    saved = await saveScreenDetails(resolved.code, resolved.sessionId, resolved.ownerId, lead);
  } else {
    const target = await cardLeadTarget(resolved);
    if (!target) return fail('not_found', 404);
    saved = target === 'unavailable' ? target : await saveCardLead(target, lead);
  }
  if (saved === 'removed') return fail('not_found', 404);
  if (saved === 'changed') return fail('details_changed', 409);
  if (saved !== 'saved') return fail('unavailable', 503);
  return json({ saved: true }, noStore);
}
