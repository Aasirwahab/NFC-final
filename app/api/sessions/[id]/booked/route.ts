import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { sameOrigin } from '@/lib/security/origin';
import { parseBookingUrl } from '@/lib/booking/link';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';

/**
 * The rep marks a lead booked by hand, for booking links that send no webhook.
 *
 *   POST   { startsAt?: ISO date-time | null }  mark booked     200 { bookingId } | 404
 *   DELETE ?booking=<id>                        undo that mark  200 | 404
 *
 * Cookie-authenticated, so both refuse a request from another origin. Both run as the
 * signed-in rep inside the database function, which refuses a session that is not theirs, is
 * not active, or is pending removal. Undo names the booking and only ever cancels a manual one.
 */
type Context = { params: Promise<{ id: string }> };

export const GET = withRep(async (rep, request, { params }: Context) => {
  const { id } = await params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (request.headers.get(OFFLINE_OWNER_HEADER) !== rep.userId) return fail('sign_in', 401);
  const db = serviceClient();
  const { data: profile, error: profileError } = await db
    .from('profiles')
    .select('booking_url')
    .eq('id', rep.userId)
    .maybeSingle();
  if (profileError) throw new Error('Could not read the booking link');
  const link = parseBookingUrl(profile?.booking_url);
  const reply = (booking: unknown) =>
    json({ booking }, { headers: { 'Cache-Control': 'no-store' } });
  if (!link) return reply(null);
  const { data: lead, error } = await db
    .from('sessions')
    .select('prospect_name, prospect_email, prospect_submitted_email, bookings(id)')
    .eq('id', id)
    .eq('user_id', rep.userId)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .in('bookings.status', ['confirmed', 'rescheduled'])
    .limit(1, { referencedTable: 'bookings' })
    .maybeSingle();
  if (error) throw new Error('Could not read the booking status');
  if (!lead || lead.bookings.length) return reply(null);
  return reply({
    link,
    name: lead.prospect_name?.trim() || '',
    email: lead.prospect_email?.trim() || lead.prospect_submitted_email?.trim() || '',
  });
});

/** Within a sane window of today, so a typo cannot park a date in the year 1900 or 9999. */
const TWO_YEARS = 2 * 365 * 24 * 3600 * 1000;
const bodySchema = z
  .object({
    // A full ISO 8601 date-time with its zone: no date-only or slash formats.
    startsAt: z.iso
      .datetime({ offset: true })
      .refine((v) => Math.abs(Date.parse(v) - Date.now()) <= TWO_YEARS)
      .nullish(),
  })
  .strict();

export const POST = withRep(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const owner = request.headers.get(OFFLINE_OWNER_HEADER);
  if (owner !== null && owner !== rep.userId) return fail('sign_in', 401);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const startsAt = parsed.data.startsAt ? new Date(parsed.data.startsAt).toISOString() : null;

  const { data, error } = await serviceClient().rpc('mark_session_booked', {
    p_session_id: id,
    p_user_id: rep.userId,
    ...(startsAt ? { p_starts_at: startsAt } : {}),
  });
  if (error) throw new Error(`mark_session_booked failed: ${error.message}`);
  if (!data) return fail('session_not_found', 404);
  return json({ ok: true, bookingId: data });
});

export const DELETE = withRep(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const booking = new URL(request.url).searchParams.get('booking') ?? '';
  if (!isUuid(booking)) return fail('invalid_request', 400);
  const { data, error } = await serviceClient().rpc('unmark_session_booked', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_booking_id: booking,
  });
  if (error) throw new Error(`unmark_session_booked failed: ${error.message}`);
  if (!data) return fail('not_found', 404);
  return json({ ok: true });
});
