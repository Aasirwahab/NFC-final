-- BEGIN ROLLBACK
-- drop function public.withdraw_prospect_request(uuid, uuid, text, text);
--
-- create or replace function public.queue_no_tap_followups(p_now timestamptz default now())
-- returns int
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_count int;
-- begin
--   insert into public.jobs(type, session_id, user_id)
--   select 'followup', s.id, s.user_id
--     from public.sessions s
--    where s.status = 'active'
--      and s.card_id is not null
--      and s.first_viewed_at is null
--      and s.details_completed_at is not null
--      and s.registered_at <  p_now - interval '24 hours'
--      -- Not for sessions from long before this feature existed.
--      and s.registered_at >= p_now - interval '30 days'
--      and s.erasure_requested_at is null
--      and not exists (select 1 from public.followup_drafts d where d.session_id = s.id)
--   on conflict do nothing;
--
--   get diagnostics v_count = row_count;
--   return v_count;
-- end $fn$;
-- END ROLLBACK

create or replace function public.queue_no_tap_followups(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count int;
begin
  insert into public.jobs(type, session_id, user_id)
  select 'followup', s.id, s.user_id
    from public.sessions s
   where s.status = 'active'
     and s.card_id is not null
     and s.first_viewed_at is null
     and s.details_completed_at is not null
     and s.registered_at <  p_now - interval '24 hours'
     -- Not for sessions from long before this feature existed.
     and s.registered_at >= p_now - interval '30 days'
     and s.erasure_requested_at is null
     and s.followup_sent_at is null
     and s.followup_outcome is null
     and not exists (select 1 from public.followup_drafts d where d.session_id = s.id)
  on conflict do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

-- Bind withdrawal to the same cookie proofs as replacement. Check them under
-- the same lock as erasure and completion, including on an idempotent retry.
create function public.withdraw_prospect_request(
  p_session_id uuid,
  p_request_id uuid,
  p_requester_token_hash text,
  p_answer_token_hash text
) returns public.prospect_requests
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_answer_token_hash text;
  v_request public.prospect_requests;
begin
  perform public.lock_session_tree(p_session_id);
  select prospect_answer_token_hash into v_answer_token_hash
    from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return null; end if;

  select * into v_request
    from public.prospect_requests
   where id = p_request_id and session_id = p_session_id
     and status in ('open', 'withdrawn')
     and (requester_token_hash = p_requester_token_hash or v_answer_token_hash = p_answer_token_hash)
   for update;
  if not found then return null; end if;

  if v_request.status = 'open' then
    update public.prospect_requests set status = 'withdrawn'
      where id = v_request.id returning * into v_request;
  end if;
  return v_request;
end $fn$;

revoke execute on function public.withdraw_prospect_request(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.withdraw_prospect_request(uuid, uuid, text, text)
  to service_role;
