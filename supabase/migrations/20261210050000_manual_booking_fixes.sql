-- BEGIN ROLLBACK
-- drop function public.unmark_session_booked(uuid, uuid, uuid);
-- Then re-create, from their own files: unmark_session_booked(uuid, uuid) (20261210040000),
-- record_booking (20261209097000) and purge_expired_sessions(int, timestamptz, int) (20261210023358),
-- and re-run the revoke/grant for unmark_session_booked(uuid, uuid) from 20261210040000.
-- END ROLLBACK

-- Review fixes for by-hand bookings (20261210040000).
--  1. Retention: a by-hand mark protects its lead from the automatic purge only for the normal
--     period counted from the meeting (or the mark, when undated). Explicit erasure never
--     looked at bookings and is unchanged.
--  2. A confirmed Cal.com booking supersedes a by-hand mark for the same lead, in the same
--     transaction and under the locks record_booking already takes.
--  3. Undo names the booking it undoes, so a stale Undo cannot cancel a newer mark.

create or replace function public.purge_expired_sessions(
  p_months int, p_now timestamptz default now(), p_limit int default 500
)
returns int
language plpgsql security definer
set search_path = public, pg_temp
set lock_timeout = '10s'
as $fn$
declare
  v_cand record;
  v_session record;
  v_count int := 0;
  v_n int;
begin
  if p_months is null or p_months < 1 then
    raise exception 'retention must be at least one month';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'batch must be 1 to 500';
  end if;

  -- A second purge (a cron run whose lease lapsed) does nothing and returns null; the cron
  -- then stops without publishing anything and tries again later.
  if not pg_try_advisory_xact_lock(hashtextextended('purge_expired_sessions', 0)) then
    return null; -- busy: distinct from "nothing was due" (0), so the cron cannot call the day done
  end if;
  -- The bookings lock, taken while this transaction holds nothing else. After it, purge only
  -- TRIES the card and session locks, so it never waits on an advisory lock while it holds rows.
  perform public.lock_bookings();

  -- An approved pilot request is an active access grant.
  delete from public.early_access_requests
   where approved_at is null
     and greatest(created_at, updated_at) < p_now - make_interval(months => 12);

  delete from public.bookings
   where session_id is null
     and coalesce(starts_at, created_at) < p_now - make_interval(months => 12);

  -- Backstop for racing Cal.com deliveries, SCRUB ONLY: purge never updates bookings.session_id
  -- (that foreign-key update needs a key-share lock on a session row, which purge must not
  -- wait for). Linking stays in record_booking. A replacement recorded unlinked while its
  -- predecessor's session was being erased has its attendee data scrubbed, and its UID
  -- tombstoned, down the chain. Stated guarantee: gone by the next purge run, within a day.
  loop
    with hit as (
      select r.id from public.bookings r
       where r.provider = 'cal.com' and r.session_id is null
         and r.rescheduled_from_uid is not null
         and encode(sha256(convert_to(r.rescheduled_from_uid, 'UTF8')), 'hex') in (
               select uid_hash from public.erased_booking_uids)
         and (r.prospect_email is not null or r.prospect_name is not null
              or encode(sha256(convert_to(r.provider_event_id, 'UTF8')), 'hex') not in (
                   select uid_hash from public.erased_booking_uids))
    ), scrubbed as (
      update public.bookings b set prospect_email = null, prospect_name = null
        from hit where b.id = hit.id
      returning b.provider_event_id
    ), tomb as (
      insert into public.erased_booking_uids(uid_hash)
      select encode(sha256(convert_to(provider_event_id, 'UTF8')), 'hex') from scrubbed
      on conflict do nothing
      returning 1
    )
    select count(*) into v_n from scrubbed;
    exit when v_n = 0;
  end loop;

  -- Legacy rows: unlinked bookings that existed when this migration ran carry no link to a
  -- predecessor (the old RPC never stored one), so the chain backstop cannot reach them. Their
  -- attendee data is scrubbed once the meeting itself is over by 7 days (the meeting's start,
  -- or, with no start time, creation, and only for a cancelled or rescheduled one). An upcoming
  -- or recent meeting always keeps its attendee; rows recorded after the migration are never
  -- touched by this rule. Guarantee for legacy replacements: seven days after their meeting.
  update public.bookings set prospect_email = null, prospect_name = null
   where legacy_unlinked and session_id is null
     and (prospect_email is not null or prospect_name is not null)
     and ((starts_at is not null and starts_at < p_now - interval '7 days')
          or (starts_at is null and status in ('cancelled', 'rescheduled')
              and created_at < p_now - interval '7 days'));

  -- Candidates are read without locks. Each is then locked in the rule's order by TRYING the
  -- card and session locks (a busy one is skipped, retried next run), then its row, and only
  -- then rechecked, in a separate statement with a fresh snapshot, so a booking or an
  -- activity that landed since the candidate list was read keeps the session.
  for v_cand in
    select s.id, s.card_id from public.sessions s
     where s.erasure_requested_at <= p_now - interval '168 hours'
        or (
          s.erasure_requested_at is null
          and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
              < p_now - make_interval(months => p_months)
          and not exists (
            select 1 from public.bookings b
             where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
             -- A by-hand mark protects a lead only for the normal period from its meeting, or from
             -- the mark when undated; never beyond it.
             and (b.provider <> 'manual'
                  or greatest(b.starts_at, b.created_at) >= p_now - make_interval(months => p_months))
          )
        )
     order by s.erasure_requested_at asc nulls last, s.id
     limit p_limit
  loop
    continue when not public.try_lock_card(v_cand.card_id);
    continue when not public.try_lock_session(v_cand.id);
    perform 1 from public.sessions where id = v_cand.id and card_id is not distinct from v_cand.card_id
       for update skip locked;
    continue when not found;
    select s.id, s.user_id into v_session from public.sessions s
     where s.id = v_cand.id
       and (s.erasure_requested_at <= p_now - interval '168 hours'
         or (s.erasure_requested_at is null
             and greatest(s.updated_at, s.registered_at, coalesce(s.first_viewed_at, s.registered_at))
                 < p_now - make_interval(months => p_months)
             and not exists (
               select 1 from public.bookings b
                where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')
             -- A by-hand mark protects a lead only for the normal period from its meeting, or from
             -- the mark when undated; never beyond it.
             and (b.provider <> 'manual'
                  or greatest(b.starts_at, b.created_at) >= p_now - make_interval(months => p_months))
             )));
    if found and public.delete_session(v_session.id, v_session.user_id) then
      v_count := v_count + 1;
    end if;
  end loop;

  -- The lead foreign key also removes queued and completed notification jobs.
  delete from public.card_leads
   where greatest(created_at, consent_at) < p_now - make_interval(months => p_months);

  return v_count;
end $fn$;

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
  v_pred            uuid;
  v_missing_session boolean;
  v_erased          boolean;
  v_chain           text[];
  v_rec             record;
begin
  -- Locks first (the rule): every session this delivery can touch, in (card, session) order:
  -- the one it names, the one its UID is already linked to, and its predecessor's.
  for v_rec in
    select s.card_id, s.id from public.sessions s
     where s.id in (
       p_session_id,
       (select session_id from public.bookings where provider = 'cal.com' and provider_event_id = p_uid),
       (select session_id from public.bookings where provider = 'cal.com' and provider_event_id = p_rescheduled_from)
     )
     order by s.card_id, s.id
  loop
    perform public.lock_card(v_rec.card_id);
    perform public.lock_session(v_rec.id);
  end loop;
  perform public.lock_bookings();

  select id into v_session from public.sessions where id = p_session_id for share;
  -- A late delivery can arrive after the session and its bookings were deleted.
  v_missing_session := p_session_id is not null and v_session is null;

  -- A reschedule arrives under a new UID and may carry no session metadata. The booking it
  -- replaces knows the session, which is locked above.
  if p_rescheduled_from is not null then
    select s.id into v_pred
      from public.bookings b join public.sessions s on s.id = b.session_id
     where b.provider = 'cal.com' and b.provider_event_id = p_rescheduled_from;
  end if;

  select status, session_id into v_old_status, v_linked
    from public.bookings
   where provider = 'cal.com' and provider_event_id = p_uid
   for update;

  if v_session is null and not v_missing_session and v_linked is null then
    v_session := v_pred;
  end if;

  -- Check after the session and booking locks. An erasure might have committed while this
  -- delivery waited: it tombstones both the erased booking's UID and, through the lock above,
  -- a reschedule of it. An erased UID may still be recorded (the rep keeps the slot), never
  -- with PII.
  v_erased := exists (
    select 1 from public.erased_booking_uids
     where uid_hash in (
       encode(sha256(convert_to(p_uid, 'UTF8')), 'hex'),
       encode(sha256(convert_to(coalesce(p_rescheduled_from, p_uid), 'UTF8')), 'hex')
     )
  );
  if v_missing_session and v_linked is null then v_erased := true; end if;
  if v_erased then
    insert into public.erased_booking_uids(uid_hash)
    values (encode(sha256(convert_to(p_uid, 'UTF8')), 'hex'))
    on conflict do nothing;
    v_missing_session := true;
    v_session := null;
    v_linked := null;
  end if;

  insert into public.bookings
    (session_id, provider, provider_event_id, prospect_email, prospect_name, starts_at, status,
     rescheduled_from_uid)
  values
    (v_session, 'cal.com', p_uid,
     case when not v_missing_session then p_email end,
     case when not v_missing_session then p_name end,
     p_starts_at, p_status, p_rescheduled_from)
  on conflict (provider, provider_event_id) do update
     set status         = excluded.status,
         rescheduled_from_uid = coalesce(bookings.rescheduled_from_uid, excluded.rescheduled_from_uid),
         starts_at      = coalesce(excluded.starts_at, bookings.starts_at),
         prospect_email = case when (v_missing_session and bookings.session_id is null) or v_erased then null
                               else coalesce(excluded.prospect_email, bookings.prospect_email) end,
         prospect_name  = case when (v_missing_session and bookings.session_id is null) or v_erased then null
                               else coalesce(excluded.prospect_name, bookings.prospect_name) end,
         session_id     = case when v_erased then null else coalesce(bookings.session_id, excluded.session_id) end;

  -- The booking this one replaces keeps its row, marked rescheduled.
  if p_rescheduled_from is not null then
    update public.bookings
       set status = 'rescheduled'
     where provider = 'cal.com'
       and provider_event_id = p_rescheduled_from
       and status <> 'rescheduled';
  end if;

  v_linked := coalesce(v_linked, v_session);

  -- Replacements that arrived before this booking was recorded point at it by UID and are
  -- still unlinked. Follow them, and their own replacements, to this session; if this booking
  -- was erased, they were too.
  select coalesce(array_agg(uid), '{}') into v_chain from (
    with recursive chain(uid) as (
      select b.provider_event_id from public.bookings b
       where b.provider = 'cal.com' and b.rescheduled_from_uid = p_uid and b.session_id is null
      union
      select b.provider_event_id from public.bookings b join chain c
        on b.rescheduled_from_uid = c.uid and b.provider = 'cal.com' and b.session_id is null
    ) select uid from chain
  ) c;
  if cardinality(v_chain) > 0 then
    if v_erased then
      insert into public.erased_booking_uids(uid_hash)
      select encode(sha256(convert_to(u, 'UTF8')), 'hex') from unnest(v_chain) u
      on conflict do nothing;
      update public.bookings set prospect_email = null, prospect_name = null
       where provider = 'cal.com' and provider_event_id = any(v_chain);
    elsif v_linked is not null then
      update public.bookings set session_id = v_linked
       where provider = 'cal.com' and provider_event_id = any(v_chain) and session_id is null;
    end if;
  end if;

  -- A confirmed Cal.com booking supersedes the rep's by-hand mark for the same lead, under the
  -- locks above, so the lead counts as booked once whichever arrived first.
  if p_status = 'confirmed' and v_linked is not null and not v_erased then
    update public.bookings set status = 'cancelled'
     where session_id = v_linked and provider = 'manual' and status in ('confirmed', 'rescheduled');
  end if;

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

drop function public.unmark_session_booked(uuid, uuid);

-- Undo one by-hand booking, by id. Only a manual booking of this rep's own session; never a
-- Cal.com one. Idempotent: retrying an already-undone id succeeds and records nothing more.
create function public.unmark_session_booked(p_session_id uuid, p_user_id uuid, p_booking_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_status text;
begin
  perform public.lock_session_tree(p_session_id);
  perform public.lock_bookings();
  perform 1 from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return false; end if;

  select status into v_status from public.bookings
   where id = p_booking_id and session_id = p_session_id and provider = 'manual'
   for update;
  if not found then return false; end if;
  if v_status = 'cancelled' then return true; end if;

  update public.bookings set status = 'cancelled' where id = p_booking_id;
  insert into public.session_events (session_id, type, meta)
  values (p_session_id, 'booking_cancelled', jsonb_build_object('manual', true));
  return true;
end $fn$;

revoke execute on function public.unmark_session_booked(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.unmark_session_booked(uuid, uuid, uuid) to service_role;
