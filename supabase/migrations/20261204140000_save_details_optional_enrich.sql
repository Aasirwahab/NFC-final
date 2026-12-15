-- Saving a lead must never depend on the AI budget. p_enqueue = false saves the
-- details and marks enrichment 'failed' (the page then shows the template pitch)
-- without queueing an enrich job.
drop function public.save_session_details(uuid, uuid, jsonb);

create function public.save_session_details(
  p_session_id uuid,
  p_user_id    uuid,
  p_details    jsonb,
  p_enqueue    boolean default true
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  update public.sessions s
     set prospect_name    = nullif(p_details->>'prospect_name', ''),
         prospect_company = nullif(p_details->>'prospect_company', ''),
         prospect_email   = nullif(p_details->>'prospect_email', ''),
         prospect_phone   = nullif(p_details->>'prospect_phone', ''),
         linkedin_url     = nullif(p_details->>'linkedin_url', ''),
         niche            = nullif(p_details->>'niche', ''),
         problems         = case
                              when jsonb_array_length(coalesce(p_details->'problems', '[]'::jsonb)) > 0
                                then array(select jsonb_array_elements_text(p_details->'problems'))
                              when s.details_completed_at is null
                                then coalesce(s.prospect_picked_problems, '{}')
                              else '{}'::text[]
                            end,
         custom_problems  = nullif(p_details->>'custom_problems', ''),
         memorable_info   = nullif(p_details->>'memorable_info', ''),
         prospect_website = nullif(p_details->>'prospect_website', ''),
         details_revision      = s.details_revision + 1,
         details_completed_at  = now(),
         -- Over budget: a pitch that already exists stays only while the name and company it
         -- was written for are unchanged; otherwise it would describe the wrong person, so
         -- the template shows.
         enrichment_status     = case when p_enqueue then 'queued'
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then 'completed'
                                      else 'failed' end,
         enrichment_last_error = case when p_enqueue then null
                                      when s.enrichment_status = 'completed'
                                       and s.prospect_name    is not distinct from nullif(p_details->>'prospect_name', '')
                                       and s.prospect_company is not distinct from nullif(p_details->>'prospect_company', '')
                                        then s.enrichment_last_error
                                      else 'daily_budget' end
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type)
  values (p_session_id, 'details_saved');

  if p_enqueue then
    insert into public.jobs(type, session_id, user_id)
    values ('enrich', p_session_id, p_user_id)
    on conflict do nothing;
  end if;

  return v_session;
end $fn$;

revoke execute on function public.save_session_details(uuid, uuid, jsonb, boolean) from public, anon, authenticated;
grant  execute on function public.save_session_details(uuid, uuid, jsonb, boolean) to service_role;
