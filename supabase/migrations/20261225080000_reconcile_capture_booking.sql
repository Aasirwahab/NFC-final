-- BEGIN ROLLBACK
-- Restore the seven-argument public.record_booking function from
-- 20261210060000_manual_booking_fixes_2.sql. Existing Cal.com rows remain valid.
-- END ROLLBACK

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
  v_promoted        boolean := false;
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

  -- Cal.com issues a new UID on reschedule. A replay of the old creation
  -- cannot reopen a terminal UID. Keep processing links and erasure below.
  if p_status = 'confirmed' and v_old_status in ('cancelled', 'rescheduled') then
    p_status := v_old_status;
  end if;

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

  -- An initial confirmation for the same slot fills in the existing manual booking.
  -- Keep its row and booking_created event. A different slot or a reschedule still
  -- follows the existing reconciliation below.
  if v_old_status is null and v_session is not null and not v_erased
     and p_status = 'confirmed' and p_rescheduled_from is null then
    update public.bookings set provider = 'cal.com', provider_event_id = p_uid
     where id = (
       select id from public.bookings
        where session_id = v_session and provider = 'manual' and status = 'confirmed'
          and (starts_at is null or starts_at = p_starts_at)
        order by created_at, id limit 1
     );
    v_promoted := found;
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
       and status = 'confirmed';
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
  -- Checked on the lead's state, not on this delivery's status: a cancelled predecessor can be
  -- the delivery that links an already-confirmed replacement to its lead.
  if v_linked is not null and not v_erased and exists (
    select 1 from public.bookings
     where session_id = v_linked and provider = 'cal.com' and status = 'confirmed'
  ) then
    update public.bookings set status = 'cancelled'
     where session_id = v_linked and provider = 'manual' and status in ('confirmed', 'rescheduled');
  end if;

  if not v_promoted and v_old_status is distinct from p_status and v_linked is not null then
    insert into public.session_events(session_id, type, meta)
    values (v_linked,
            case when p_status = 'cancelled' then 'booking_cancelled' else 'booking_created' end,
            jsonb_build_object('uid', p_uid, 'starts_at', p_starts_at));
  end if;

  return case
    when v_promoted then 'updated'
    when v_old_status is null then 'created'
    when v_old_status is distinct from p_status then 'updated'
    else 'unchanged'
  end;
end $fn$;
