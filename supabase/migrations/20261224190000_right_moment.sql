-- A rep can clear their own cap.
-- The cap covers booking alerts only.
-- A capped booking alert also drops the matching first-open email. Today still shows it.
-- Rollback: turn RIGHT_MOMENT_ENABLED off, then roll back the app.
-- drop function public.claim_right_moment_alert(uuid, text);
-- drop function public.record_right_moment(uuid, text);
-- drop function public.right_moment_saved_at(uuid, timestamptz);
-- delete from public.jobs where type = 'notify_booking';
-- update public.jobs set payload = payload - 'alert_reserved_at'
--   where type = 'notify_tap' and payload ? 'alert_reserved_at';
-- delete from public.session_events where type = 'page_returned';
-- drop index public.right_moment_one_booking;
-- alter table public.profiles drop column notify_booking_enabled, drop column notify_booking_dispatches;
-- The booking_opened events remain ordinary engagement history.

alter table public.profiles
  add column notify_booking_enabled boolean not null default true,
  add column notify_booking_dispatches timestamptz[] not null default '{}';

-- Both new events and jobs follow their session's erasure and retention cascade.
-- Keep the booking job after completion so the same lead can never queue another.
create unique index right_moment_one_booking on public.jobs(session_id)
  where type = 'notify_booking';

-- details_completed_at can move on edit. The first saved event is stable.
create function public.right_moment_saved_at(p_session_id uuid, p_fallback timestamptz)
returns timestamptz
language sql stable set search_path = public, pg_temp
as $fn$
  select coalesce(min(occurred_at), p_fallback)
    from public.session_events where session_id = p_session_id and type = 'details_saved';
$fn$;

create function public.record_right_moment(p_session_id uuid, p_type text)
returns void
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_now timestamptz;
  v_mature boolean;
begin
  if p_type is null or p_type not in ('page_returned', 'booking_opened') then return; end if;
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions where id = p_session_id
    and status = 'active' and erasure_requested_at is null;
  if not found then return; end if;

  v_now := clock_timestamp();
  v_mature := v_now >= public.right_moment_saved_at(
    p_session_id, coalesce(v_session.details_completed_at, v_session.registered_at)
  ) + interval '30 minutes';

  if p_type = 'page_returned' then
    if not v_mature or v_session.first_viewed_at is null or exists (
      select 1 from public.session_events where session_id = p_session_id
        and type = 'page_returned' and occurred_at > v_now - interval '30 minutes'
    ) then return; end if;
  elsif exists (select 1 from public.bookings
    where session_id = p_session_id and status in ('confirmed', 'rescheduled'))
  then return; end if;

  insert into public.session_events(session_id, type, occurred_at)
    values (p_session_id, p_type, v_now);

  if p_type = 'booking_opened' and v_mature then
    insert into public.jobs(type, session_id, user_id, payload, run_after)
      values ('notify_booking', p_session_id, v_session.user_id,
              jsonb_build_object('opened_at', v_now), v_now + interval '15 minutes')
      on conflict do nothing;
  end if;
end $fn$;

-- Run immediately before dispatch. Session locks choose one alert for a visit;
-- the rep lock serializes reservations for different leads on the same local day.
create function public.claim_right_moment_alert(p_job_id uuid, p_worker text)
returns boolean
language plpgsql set search_path = public, pg_temp
as $fn$
declare
  v_session_id uuid;
  v_session public.sessions;
  v_job public.jobs;
  v_opened timestamptz;
  v_now timestamptz;
  v_zone text;
  v_day date;
  v_dispatches timestamptz[];
begin
  select session_id into v_session_id from public.jobs where id = p_job_id;
  if v_session_id is null then return false; end if;
  perform public.lock_session_tree(v_session_id);

  select * into v_session from public.sessions where id = v_session_id
    and status = 'active' and erasure_requested_at is null for share;
  if not found then return false; end if;
  select * into v_job from public.jobs where id = p_job_id and user_id = v_session.user_id
    and status = 'running' and locked_by = p_worker for update;
  if not found then return false; end if;

  if v_job.type = 'notify_tap' then
    if v_session.first_viewed_at is null or
       v_session.first_viewed_at < public.right_moment_saved_at(
         v_session.id, coalesce(v_session.details_completed_at, v_session.registered_at)
       ) + interval '30 minutes' then return false; end if;

    -- Once tap dispatch starts, its existing provider idempotency key owns the visit.
    if v_job.payload ? 'alert_reserved_at' then return true; end if;
    if exists (select 1 from public.jobs b
      where b.session_id = v_session.id and b.type = 'notify_booking'
        and abs(extract(epoch from (v_session.first_viewed_at -
          (b.payload->>'opened_at')::timestamptz))) < 1800
        and (b.payload ? 'alert_reserved_at' or
          (b.status in ('queued', 'running') and exists (
            select 1 from public.profiles where id = b.user_id and notify_booking_enabled
          )))
    ) then return false; end if;
  elsif v_job.type = 'notify_booking' then
    -- Keep only rep-level timestamps so erasing a lead cannot free a slot on the same day.
    select timezone, notify_booking_dispatches into v_zone, v_dispatches from public.profiles
      where id = v_job.user_id and notify_booking_enabled for no key update;
    if not found then return false; end if;
    v_now := clock_timestamp();
    v_opened := (v_job.payload->>'opened_at')::timestamptz;
    if v_opened is null or v_now < v_opened + interval '15 minutes'
       or v_session.followup_outcome is not null
       or v_session.followup_sent_at >= v_opened
       or exists (select 1 from public.bookings
         where session_id = v_session.id and status in ('confirmed', 'rescheduled'))
       or exists (select 1 from public.followup_events
         where session_id = v_session.id and kind = 'marked_sent' and created_at >= v_opened)
       or exists (select 1 from public.autopilot_sends
         where session_id = v_session.id and (state = 'sending' or sent_at >= v_opened))
       or exists (select 1 from public.followup_drafts
         where session_id = v_session.id and sent_at >= v_opened)
       or (abs(extract(epoch from (v_session.first_viewed_at - v_opened))) < 1800
         and exists (select 1 from public.jobs t
           where t.session_id = v_session.id and t.type = 'notify_tap'
             and (t.payload ? 'alert_reserved_at' or t.steps->>'send' = 'sent')))
       or (coalesce(nullif(btrim(v_session.prospect_email), ''),
                    nullif(btrim(v_session.prospect_submitted_email), ''),
                    nullif(btrim(v_session.prospect_phone), ''),
                    nullif(btrim(v_session.prospect_submitted_phone), ''),
                    nullif(btrim(v_session.linkedin_url), '')) is null
         and not exists (select 1 from public.card_leads where session_id = v_session.id)
         and not exists (select 1 from public.prospect_requests
           where session_id = v_session.id and status <> 'withdrawn'))
    then return false; end if;

    -- The same job can reuse its slot while Resend still honours the first send's key.
    if v_job.payload ? 'alert_reserved_at' then
      return (v_job.payload->>'alert_reserved_at')::timestamptz > clock_timestamp() - interval '24 hours';
    end if;

    if not exists (select 1 from pg_timezone_names where name = v_zone) then v_zone := 'UTC'; end if;
    v_day := (v_now at time zone v_zone)::date;
    if (select count(*) from unnest(v_dispatches) sent_at
        where (sent_at at time zone v_zone)::date = v_day) >= 3 then return false; end if;

    update public.profiles
       set notify_booking_dispatches = array(
         select sent_at from unnest(v_dispatches) sent_at where sent_at >= v_now - interval '48 hours'
       ) || v_now
     where id = v_job.user_id;
  else
    return false;
  end if;

  update public.jobs set payload = payload || jsonb_build_object('alert_reserved_at', clock_timestamp())
    where id = p_job_id;
  return true;
end $fn$;

revoke execute on function public.right_moment_saved_at(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.record_right_moment(uuid, text) from public, anon, authenticated;
revoke execute on function public.claim_right_moment_alert(uuid, text) from public, anon, authenticated;
grant execute on function public.right_moment_saved_at(uuid, timestamptz) to service_role;
grant execute on function public.record_right_moment(uuid, text) to service_role;
grant execute on function public.claim_right_moment_alert(uuid, text) to service_role;
