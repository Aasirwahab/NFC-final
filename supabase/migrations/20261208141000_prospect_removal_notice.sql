-- Rollback:
-- drop function public.prospect_remove_session(uuid, uuid, text);
-- drop table public.prospect_removals;
--
-- When a prospect removes their own record the session, its events and its jobs go, so
-- nothing on the rep's side could say it happened. This keeps a notice with NO personal
-- data (who it was is gone): which rep, which event, when, and which proof was used, so
-- a removal made with the weakest proof (the first-visit token) is visible to the rep.
-- The notice and the deletion are one transaction: no removal is ever silent.

create table public.prospect_removals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid references public.events(id) on delete set null,
  removed_at timestamptz not null default now(),
  proof text not null check (proof in ('first_visit', 'answers', 'screen'))
);
create index prospect_removals_user on public.prospect_removals(user_id, removed_at desc);
create index prospect_removals_event on public.prospect_removals(event_id);

alter table public.prospect_removals enable row level security;
-- No policy and no grant for API roles (T-017): the app reads it with the service role,
-- scoped to the signed-in rep.
revoke all on public.prospect_removals from public, anon, authenticated;
grant all on public.prospect_removals to service_role;

create function public.prospect_remove_session(
  p_session_id uuid, p_user_id uuid, p_proof text
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_event uuid;
begin
  select event_id into v_event from public.sessions
   where id = p_session_id and user_id = p_user_id for update;
  if not found then return false; end if;
  insert into public.prospect_removals(user_id, event_id, proof)
  values (p_user_id, v_event, p_proof);
  return public.delete_session(p_session_id, p_user_id);
end $fn$;

revoke execute on function public.prospect_remove_session(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.prospect_remove_session(uuid, uuid, text) to service_role;
