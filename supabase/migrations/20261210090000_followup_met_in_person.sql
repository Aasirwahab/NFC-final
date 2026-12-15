-- BEGIN ROLLBACK
-- drop function public.mark_met_in_person(uuid, uuid);
-- update public.sessions set followup_outcome = null where followup_outcome = 'met_in_person';
-- alter table public.sessions drop constraint sessions_followup_outcome_check;
-- alter table public.sessions add constraint sessions_followup_outcome_check
--   check (followup_outcome in ('replied', 'dropped'));
-- END ROLLBACK

set local lock_timeout = '5s';

-- "Mark as met in person": the rep met them and has nothing to send. It closes the follow-up
-- WITHOUT claiming anything was sent: followup_sent_at stays null and no 'followup_sent' event is
-- written, so nothing that counts sent follow-ups counts it. Because followup_outcome is set, the
-- no-tap draft job skips the lead and mark_followup_sent answers 'followup_closed'. Prospect reply
-- gates only close on 'dropped' / 'replied', so a prospect can still ask for contact afterwards.
-- Expand-only: old code never reads or writes the new value.
alter table public.sessions drop constraint sessions_followup_outcome_check;
alter table public.sessions
  add constraint sessions_followup_outcome_check
  check (followup_outcome in ('replied', 'dropped', 'met_in_person')) not valid;
alter table public.sessions validate constraint sessions_followup_outcome_check;

-- The rep's own active session with no removal pending. Idempotent: true when it is (now) met in
-- person. False when the session is not theirs. Raises 'followup_closed' when the follow-up already
-- ended another way (sent by hand, replied, dropped): that must not be overwritten.
create function public.mark_met_in_person(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return false; end if;
  if v_session.followup_outcome = 'met_in_person' then return true; end if;
  if v_session.followup_outcome is not null or v_session.followup_sent_at is not null then
    raise exception 'followup_closed' using errcode = 'P0001';
  end if;
  update public.sessions set followup_outcome = 'met_in_person' where id = p_session_id;
  return true;
end $fn$;

revoke execute on function public.mark_met_in_person(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_met_in_person(uuid, uuid) to service_role;
