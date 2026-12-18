-- Only an explicit rep action can retry a failed lookup. Ordinary saves remain idempotent.
create function public.retry_profile_fetch(p_session_id uuid, p_user_id uuid, p_url text)
returns boolean language plpgsql security invoker set search_path = public, pg_temp
as $fn$
declare
  r public.lead_profile;
begin
  if p_url is null or p_url = '' then return false; end if;
  perform public.lock_session(p_session_id);
  perform 1 from public.sessions where id = p_session_id and user_id = p_user_id
    and status = 'active' and erasure_requested_at is null for update;
  if not found then return false; end if;
  if exists (select 1 from public.jobs where session_id = p_session_id
    and type = 'profile_fetch' and status in ('queued','running')) then return false; end if;
  select * into r from public.lead_profile where session_id = p_session_id for update;
  if found then
    if r.user_id <> p_user_id or p_url = any(r.removed_urls) then return false; end if;
    if r.url = p_url then
      if r.status not in ('error','skipped') or r.updated_at > now() - interval '60 seconds'
        then return false; end if;
      update public.lead_profile set status = 'queued' where id = r.id;
    end if;
  end if;
  -- The existing RPC revalidates the canonical URL under the same lock. Roll
  -- back the temporary queued state too if the link changed during the request.
  if not public.enqueue_profile_fetch(p_session_id,p_user_id,p_url) then
    raise exception 'profile_retry_stale' using errcode = 'P5101';
  end if;
  return true;
exception when sqlstate 'P5101' then return false;
end $fn$;
revoke execute on function public.retry_profile_fetch(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.retry_profile_fetch(uuid,uuid,text) to service_role;
