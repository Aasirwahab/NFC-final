-- BEGIN ROLLBACK
-- drop function public.record_booking(text, text, uuid, timestamptz, text, text, text, text);
-- END ROLLBACK

-- A metadata-free delivery can replace one active manual mark for a confirmed
-- organizer and matching attendee, at the exact slot or on a recent undated mark.
-- Keep the usual UID and reschedule behavior in the existing function.
create function public.record_booking(
  p_uid text, p_status text, p_session_id uuid, p_starts_at timestamptz,
  p_email text, p_name text, p_rescheduled_from text, p_host_email text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_matches uuid[];
  v_candidate uuid;
  v_linked uuid;
begin
  if p_session_id is null and p_rescheduled_from is null and p_status = 'confirmed'
     and p_email <> '' and p_host_email <> '' then
    for pass in 1..2 loop
      select array(
        select s.id from public.bookings b
        join public.sessions s on s.id = b.session_id
        join auth.users u on u.id = s.user_id
        where b.provider = 'manual' and b.status = 'confirmed'
          and (b.starts_at = p_starts_at
               or (b.starts_at is null and b.created_at >= now() - interval '60 days'
                   -- An old delivery for the same attendee is not this encounter.
                   and p_starts_at >= greatest(s.registered_at, b.created_at)))
          and s.status = 'active' and s.erasure_requested_at is null
          and u.email_confirmed_at is not null and lower(u.email) = lower(p_host_email)
          and lower(p_email) = lower(coalesce(nullif(btrim(s.prospect_email), ''),
                                            s.prospect_submitted_email))
        limit 2
      ) into v_matches;
      exit when cardinality(v_matches) <> 1;
      if pass = 1 then
        select session_id into v_linked from public.bookings
         where provider = 'cal.com' and provider_event_id = p_uid;
        exit when v_linked is not null;
        v_candidate := v_matches[1];
        perform public.lock_session_tree(v_candidate);
        perform public.lock_bookings();
        select session_id into v_linked from public.bookings
         where provider = 'cal.com' and provider_event_id = p_uid;
        if v_linked is not null and v_linked <> v_candidate then
          raise exception 'booking_link_changed' using errcode = '40001';
        end if;
      elsif v_matches[1] = v_candidate then
        p_session_id := v_candidate;
      end if;
    end loop;
    if v_candidate is not null and p_session_id is null and v_linked is null
       and not exists (
         select 1 from public.sessions
          where id = v_candidate and status = 'active' and erasure_requested_at is null
       ) then
      -- The once-matching lead was removed while we waited. The shared writer
      -- scrubs even an existing unlinked row when its UID is tombstoned.
      insert into public.erased_booking_uids(uid_hash)
      values (encode(sha256(convert_to(p_uid, 'UTF8')), 'hex'))
      on conflict do nothing;
    end if;
  end if;
  return public.record_booking(p_uid, p_status, p_session_id, p_starts_at, p_email, p_name,
                               p_rescheduled_from);
end $fn$;

revoke execute on function public.record_booking(text, text, uuid, timestamptz, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_booking(text, text, uuid, timestamptz, text, text, text, text)
  to service_role;
