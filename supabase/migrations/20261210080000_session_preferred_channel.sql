-- BEGIN ROLLBACK
-- drop function public.set_preferred_channel(uuid, uuid, text);
-- alter table public.sessions drop constraint sessions_preferred_channel_check;
-- alter table public.sessions drop column preferred_channel;
-- END ROLLBACK

set local lock_timeout = '5s';

-- How the rep chose to reach this one lead ("Reach by"). Null = no choice: the app then uses the
-- rep's first enabled channel. Expand-only: old code ignores the column.
alter table public.sessions add column preferred_channel text;
alter table public.sessions
  add constraint sessions_preferred_channel_check
  check (preferred_channel in ('linkedin', 'whatsapp', 'email', 'call', 'text'));

-- The rep's write path: the rep's own, active session that is not pending removal. Null clears the
-- choice. Returns false for any other session. Service role only, with the signed-in rep's id;
-- locks follow THE LOCK RULE (card, then session) so a removal that commits first always wins.
create function public.set_preferred_channel(p_session_id uuid, p_user_id uuid, p_channel text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session_tree(p_session_id);
  update public.sessions
     set preferred_channel = p_channel
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null;
  return found;
end $fn$;

revoke execute on function public.set_preferred_channel(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.set_preferred_channel(uuid, uuid, text) to service_role;
