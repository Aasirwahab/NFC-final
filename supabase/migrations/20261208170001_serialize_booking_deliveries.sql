-- Keep booking linkage live through the delivery and serialize same-UID replays.

create or replace function public.record_booking(
  p_uid             text,
  p_status          text,
  p_session_id      uuid,
  p_starts_at       timestamptz,
  p_email           text,
  p_name            text,
  p_rescheduled_from text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session         uuid;
  v_old_status      text;
  v_linked          uuid;
  v_missing_session boolean;
begin
  -- An unseen UID has no booking row to lock yet.
  perform pg_advisory_xact_lock(hashtextextended('booking:' || p_uid, 0));

  select id into v_session from public.sessions where id = p_session_id for share;
  -- A late delivery can arrive after the session and its bookings were deleted.
  v_missing_session := p_session_id is not null and v_session is null;

  -- A cancellation may omit the session metadata. Lock its stored session
  -- before the booking row, in the same order as delete_session.
  select session_id into v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid;
  if v_linked is distinct from v_session then
    perform 1 from public.sessions where id = v_linked for share;
  end if;

  select status, session_id into v_old_status, v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid
   for update;

  insert into public.bookings
    (session_id, provider, provider_event_id, prospect_email, prospect_name, starts_at, status)
  values
    (v_session, 'cal.com', p_uid,
     case when not v_missing_session then p_email end,
     case when not v_missing_session then p_name end,
     p_starts_at, p_status)
  on conflict (provider, provider_event_id) do update
     set status         = excluded.status,
         starts_at      = coalesce(excluded.starts_at, bookings.starts_at),
         prospect_email = case when v_missing_session and bookings.session_id is null then null
                               else coalesce(excluded.prospect_email, bookings.prospect_email) end,
         prospect_name  = case when v_missing_session and bookings.session_id is null then null
                               else coalesce(excluded.prospect_name, bookings.prospect_name) end,
         session_id     = coalesce(bookings.session_id, excluded.session_id);

  -- The booking this one replaces keeps its row, marked rescheduled.
  if p_rescheduled_from is not null then
    update public.bookings
       set status = 'rescheduled'
     where provider = 'cal.com'
       and provider_event_id = p_rescheduled_from
       and status <> 'rescheduled';
  end if;

  v_linked := coalesce(v_linked, v_session);

  if v_old_status is distinct from p_status and v_linked is not null then
    insert into public.session_events(session_id, type, meta)
    values (v_linked,
            case when p_status = 'cancelled' then 'booking_cancelled' else 'booking_created' end,
            jsonb_build_object('uid', p_uid, 'starts_at', p_starts_at));
  end if;

  return case
    when v_old_status is null then 'created'
    when v_old_status is distinct from p_status then 'updated'
    else 'unchanged'
  end;
end $fn$;

create or replace function public.purge_expired_sessions(p_months int, p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ids   uuid[];
  v_cards uuid[];
begin
  if p_months is null or p_months < 1 then
    raise exception 'retention must be at least one month';
  end if;

  -- Pilot requests: unapproved only (an approved row is an access grant). The privacy
  -- page promises twelve months, so the cutoff is fixed and does not follow p_months
  -- (the session retention setting, which may be shorter).
  delete from public.early_access_requests
   where approved_at is null
     and greatest(created_at, updated_at) < p_now - make_interval(months => 12);

  -- Bookings with no session: nothing else will ever remove them (20261208160000).
  delete from public.bookings
   where session_id is null
     and coalesce(starts_at, created_at) < p_now - make_interval(months => 12);

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  -- Match delete_session and record_booking: lock sessions before bookings.
  -- Busy sessions can be picked up on a later retention run.
  select array_agg(candidate.id) into v_ids
    from (
      select s.id
        from public.sessions s
       where greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
             < p_now - make_interval(months => p_months)
         and not exists (
           select 1 from public.bookings b
            where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
         )
       order by s.id
       for update of s skip locked
       limit 500
    ) candidate;

  -- A booking could have committed between the candidate snapshot and its
  -- row lock. Recheck with a fresh snapshot while holding that lock.
  select array_agg(s.id), array_agg(s.card_id)
    into v_ids, v_cards
    from public.sessions s
   where s.id = any(v_ids)
     and not exists (
       select 1 from public.bookings b
        where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
     );

  if v_ids is null then
    return 0;
  end if;

  delete from public.bookings where session_id = any(v_ids);
  delete from public.sessions where id = any(v_ids);
  update public.cards set status = 'voided' where id = any(v_cards) and status <> 'voided';

  return cardinality(v_ids);
end $fn$;
