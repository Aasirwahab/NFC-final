import { serviceClient } from '@/lib/db/service';
import { pilotRow } from '@/lib/insignar/pilot-request';
import { env } from '@/lib/env';
import { sendEmail } from '@/lib/email/mailer';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

/**
 * POST /api/insignar/pilot: the landing page's pilot request.
 *
 * Saved to the existing early_access_requests table (one row per email; a
 * repeat request is ignored, so nobody can overwrite someone else's). Same rate limit and honeypot idea as the
 * home page's early-access action. Staff (STAFF_EMAILS) are emailed best-effort
 * when a mail provider is configured; the saved row is the source of truth.
 */
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const ip = clientIp(req.headers);

  // Malformed bodies and honeypot hits spend a small separate budget, so they can
  // never use up the real request limit for a visitor on the same network.
  const malformed = async () => {
    const limit = await checkRateLimit('pilotMalformed', ip);
    return limit.allowed
      ? null
      : Response.json({ ok: false, error: 'rate_limited' }, { status: 429 });
  };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return (
      (await malformed()) ?? Response.json({ ok: false, error: 'invalid_json' }, { status: 400 })
    );
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return (
      (await malformed()) ?? Response.json({ ok: false, error: 'invalid_input' }, { status: 400 })
    );
  }

  // A bot that fills the invisible field is told thanks and nothing is saved.
  if ('website' in body && typeof body.website === 'string' && body.website.trim()) {
    await malformed();
    return Response.json({ ok: true });
  }

  const limit = await checkRateLimit('earlyAccess', ip);
  if (!limit.allowed) return Response.json({ ok: false, error: 'rate_limited' }, { status: 429 });

  const row = pilotRow(body as Record<string, unknown>);
  if (!row) return Response.json({ ok: false, error: 'invalid_input' }, { status: 400 });

  const { data: inserted, error } = await serviceClient()
    .from('early_access_requests')
    .upsert(row, { onConflict: 'email', ignoreDuplicates: true }) // never overwrite an existing request
    .select('id')
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: 'pilot_request_save_failed', error: error.message }));
    return Response.json({ ok: false, error: 'save_failed' }, { status: 500 });
  }

  // A repeat request is recent activity: keep the pending row alive for retention,
  // never touching approval fields.
  if (!inserted) {
    const { error: touchError } = await serviceClient()
      .from('early_access_requests')
      .update({ updated_at: new Date().toISOString() })
      .eq('email', row.email)
      .is('approved_at', null);
    if (touchError) {
      console.error(JSON.stringify({ event: 'pilot_touch_failed', error: touchError.message }));
    }
  }

  // Only a new request is news; a repeat (ignored above) would email unsaved data.
  if (inserted) {
    await notifyStaff(row).catch((e) =>
      console.error(JSON.stringify({ event: 'pilot_notify_failed', error: String(e) })),
    );
  }
  return Response.json({ ok: true });
}

async function notifyStaff(row: NonNullable<ReturnType<typeof pilotRow>>) {
  const text = `New pilot request\n\n${JSON.stringify(row, null, 2)}`;
  const day = new Date().toISOString().slice(0, 10);
  await Promise.all(
    env.STAFF_EMAILS.map((to) =>
      sendEmail({
        to,
        subject: 'INSIGNAR pilot request',
        text,
        html: `<pre>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`,
        idempotencyKey: `pilot-${row.email}-${day}-${to}`,
      }),
    ),
  );
}
