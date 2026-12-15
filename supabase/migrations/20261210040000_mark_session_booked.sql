-- BEGIN ROLLBACK
-- drop function public.unmark_session_booked(uuid, uuid);
-- drop function public.mark_session_booked(uuid, uuid, timestamptz);
-- Rows with provider = 'manual' are ordinary bookings rows with no personal data. They may stay,
-- or be removed with: delete from public.bookings where provider = 'manual';
-- END ROLLBACK

-- A rep marks a lead booked by hand, for booking links that send no webhook (Calendly, Google,
-- HubSpot ...). The row is a normal bookings row (provider 'manual', status 'confirmed', no
-- attendee data), so every reader of bookings (the prospect page, the reply-closing rule,
-- digests, scorecard, export) and the erasure functions, which delete by session_id, treat it
-- exactly like a Cal.com booking. bookings.provider has no CHECK and (provider,
-- provider_event_id) is unique, so a generated uuid is the event id: no schema change.
--
-- Locks follow THE LOCK RULE (20261209097000): card, session, then bookings, then row locks.
-- Both functions return null / false for a session that is not the rep's, not active, or
-- pending erasure. They run only through the service role, with the signed-in rep's id.

create function public.mark_session_booked(
  p_session_id uuid,
  p_user_id uuid,
  p_starts_at timestamptz default null
) returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id uuid;
begin
  perform public.lock_session_tree(p_session_id);
  perform public.lock_bookings();
  perform 1 from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return null; end if;

  -- Already booked (by Cal.com or by hand): return that booking, add nothing.
  select id into v_id from public.bookings
   where session_id = p_session_id and status in ('confirmed', 'rescheduled')
   order by created_at limit 1;
  if found then return v_id; end if;

  insert into public.bookings (session_id, provider, provider_event_id, starts_at, status)
  values (p_session_id, 'manual', gen_random_uuid()::text, p_starts_at, 'confirmed')
  returning id into v_id;

  insert into public.session_events (session_id, type, meta)
  values (p_session_id, 'booking_created',
          jsonb_build_object('manual', true, 'starts_at', p_starts_at));
  return v_id;
end $fn$;

-- Undo a mis-tap: cancels the session's manual bookings. Never touches a Cal.com booking.
create function public.unmark_session_booked(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_cancelled int;
begin
  perform public.lock_session_tree(p_session_id);
  perform public.lock_bookings();
  perform 1 from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return false; end if;

  update public.bookings set status = 'cancelled'
   where session_id = p_session_id and provider = 'manual'
     and status in ('confirmed', 'rescheduled');
  get diagnostics v_cancelled = row_count;
  if v_cancelled = 0 then return false; end if;

  insert into public.session_events (session_id, type, meta)
  values (p_session_id, 'booking_cancelled', jsonb_build_object('manual', true));
  return true;
end $fn$;

revoke execute on function public.mark_session_booked(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.mark_session_booked(uuid, uuid, timestamptz) to service_role;
revoke execute on function public.unmark_session_booked(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.unmark_session_booked(uuid, uuid) to service_role;
