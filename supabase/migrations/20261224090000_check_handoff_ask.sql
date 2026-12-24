-- BEGIN ROLLBACK
-- drop function public.followup_record_handoff(uuid, uuid, uuid, uuid, text, text);
-- END ROLLBACK

-- The hand-off must answer the ask that was shown. The session lock held by
-- followup_handoff_open also serializes withdrawal, replacement and completion.
create function public.followup_record_handoff(
  p_session_id uuid, p_user_id uuid, p_version_id uuid,
  p_ask_id uuid, p_ask_channel text, p_ask_contact text
) returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_open text;
  v_ask_id uuid;
  v_ask_channel text;
  v_ask_contact text;
begin
  v_open := public.followup_handoff_open(p_session_id, p_user_id);
  if v_open is null then return null; end if;
  if v_open = 'closed' then raise exception 'followup_closed'; end if;

  select r.id, r.channel, r.contact_value into v_ask_id, v_ask_channel, v_ask_contact
    from public.prospect_requests r
    join public.sessions s on s.id = r.session_id
   where r.session_id = p_session_id and r.status = 'open' and s.card_id is not null
     for update of r; -- full removal deletes the ask without the session lock
  if (v_ask_id, v_ask_channel, v_ask_contact) is distinct from
     (p_ask_id, p_ask_channel, p_ask_contact) then
    raise exception 'ask_changed';
  end if;

  return public.followup_record(p_session_id, p_user_id, 'handed_off', p_version_id);
end $fn$;

revoke execute on function public.followup_record_handoff(uuid, uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.followup_record_handoff(uuid, uuid, uuid, uuid, text, text)
  to service_role;
