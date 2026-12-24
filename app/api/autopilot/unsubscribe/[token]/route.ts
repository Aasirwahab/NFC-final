import { NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { optOut } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { readOptOutToken } from '@/lib/mailbox/crypto';

type Context = { params: Promise<{ token: string }> };

/**
 * POST /api/autopilot/unsubscribe/[token]: the mail app's own Unsubscribe button (RFC 8058). No
 * sign-in and no same-origin check, because mail services send it; the signed token is the proof.
 *
 * It works even while AUTOPILOT_ENABLED is off: switching the feature off must not break the way
 * out of an email already sent. Without a valid token there is nothing here.
 */
export async function POST(request: Request, context: Context) {
  const { token } = await context.params;
  const who = env.AUTOPILOT_SECRET_KEY ? readOptOutToken(env.AUTOPILOT_SECRET_KEY, token) : null;
  if (!who) return fail('not_found', 404);
  const form = await request.formData().catch(() => null);
  const values = form?.getAll('List-Unsubscribe');
  if (values?.length !== 1 || values[0] !== 'One-Click') return fail('invalid_request', 400);
  await optOut(who.userId, who.addressHash);
  return new Response(null, { status: 204 });
}

/** Someone opened the header's link by hand: show them the page. Opening never opts anyone out. */
export async function GET(_request: Request, context: Context) {
  const { token } = await context.params;
  if (!env.AUTOPILOT_SECRET_KEY || !readOptOutToken(env.AUTOPILOT_SECRET_KEY, token))
    return fail('not_found', 404);
  return NextResponse.redirect(new URL(`/u/${token}`, env.NEXT_PUBLIC_APP_URL), 303);
}
