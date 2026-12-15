-- Bind queued enrichment to its paid details revision. A running job keeps
-- its checkpoints and revision until the worker releases it.
-- CREATE OR REPLACE retains the existing owners and EXECUTE grants.

create or replace function public.save_session_details(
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
    insert into public.jobs(type, session_id, user_id, payload)
    values ('enrich', p_session_id, p_user_id,
            jsonb_build_object('details_revision', v_session.details_revision))
    on conflict (session_id, type) where status in ('queued', 'running') do update
       set payload = jobs.payload || excluded.payload,
           steps = '{}'::jsonb,
           run_after = now(),
           last_error = null
     where jobs.status = 'queued';
  else
    update public.jobs
       set status = 'dead', last_error = 'daily_budget'
     where session_id = p_session_id and type = 'enrich' and status = 'queued';
  end if;

  return v_session;
end $fn$;

create or replace function public.confirm_prospect_website(
  p_session_id uuid,
  p_user_id    uuid,
  p_website    text
) returns public.sessions
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  update public.sessions s
     set prospect_website      = nullif(p_website, ''),
         details_revision      = s.details_revision + 1,
         enrichment_status     = 'queued',
         enrichment_last_error = null
   where s.id = p_session_id
     and s.user_id = p_user_id
     and s.status = 'active'
  returning * into v_session;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  insert into public.session_events(session_id, type, meta)
  values (p_session_id, 'website_confirmed', jsonb_build_object('website', p_website));

  insert into public.jobs(type, session_id, user_id, payload)
  values ('enrich', p_session_id, p_user_id,
          jsonb_build_object('details_revision', v_session.details_revision))
  on conflict (session_id, type) where status in ('queued', 'running') do update
     set payload = jobs.payload || excluded.payload,
         steps = '{}'::jsonb,
         run_after = now(),
         last_error = null
   where jobs.status = 'queued';

  return v_session;
end $fn$;

create or replace function public.requeue_enrichment(
  p_session_id uuid,
  p_user_id    uuid,
  p_guidance   text default null
) returns public.sessions
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id and status = 'active'
     for update;

  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  if v_session.details_completed_at is null then
    raise exception 'details_missing' using errcode = 'P0001';
  end if;

  update public.sessions
     set details_revision      = details_revision + 1,
         enrichment_status     = 'queued',
         enrichment_last_error = null,
         pitch_guidance        = nullif(left(btrim(coalesce(p_guidance, '')), 200), '')
   where id = p_session_id
  returning * into v_session;

  insert into public.session_events(session_id, type)
  values (p_session_id, 're_enrich_requested');

  insert into public.jobs(type, session_id, user_id, payload)
  values ('enrich', p_session_id, p_user_id,
          jsonb_build_object('details_revision', v_session.details_revision))
  on conflict (session_id, type) where status in ('queued', 'running') do update
     set payload = jobs.payload || excluded.payload,
         steps = '{}'::jsonb,
         run_after = now(),
         last_error = null
   where jobs.status = 'queued';

  return v_session;
end $fn$;

-- Claim and reap skip a candidate if a save or deletion already holds its
-- session. These batch transitions lock candidates first, so they must not
-- wait on a session whose writer may be waiting on that candidate.
create or replace function public.claim_jobs(p_worker text, p_limit int, p_types text[] default null)
returns setof public.jobs
language sql
set search_path = public, pg_temp
as $fn$
  with candidates as materialized (
    select id, type, session_id, run_after, payload, steps
      from public.jobs
     where status = 'queued'
       and run_after <= now()
       and (p_types is null or type = any(p_types))
     order by run_after
     for update skip locked
     -- Leave room for candidates whose sessions are busy.
     limit p_limit::bigint * 5
  ), ready as materialized (
    select c.id, s.details_revision,
           coalesce(s.enrichment_last_error = 'daily_budget', false) as budget_denied,
           -- Pre-migration jobs may have a snapshot but no revision in their payload.
           case when s.details_revision is not null
                 and s.enrichment_last_error is distinct from 'daily_budget'
             then coalesce((c.payload->>'details_revision')::int,
                           (c.steps #>> '{snapshot,session,details_revision}')::int)
           end as job_revision
      from candidates c
      left join lateral (
        select details_revision, enrichment_last_error from public.sessions
         where id = c.session_id and c.type = 'enrich'
         for no key update skip locked
      ) s on true
     where c.type <> 'enrich' or c.session_id is null or s.details_revision is not null
     order by c.run_after
     limit p_limit
  ), transitioned as (
    -- A budget refusal from before this migration could leave a queued job.
    update public.jobs j
       set status     = case when r.budget_denied then 'dead' else 'running' end,
           locked_at  = case when r.budget_denied then null else now() end,
           locked_by  = case when r.budget_denied then null else p_worker end,
           attempts   = case when r.budget_denied then j.attempts
                             when r.job_revision < r.details_revision then 1
                             else j.attempts + 1 end,
           updated_at = now(),
           last_error = case when r.budget_denied then 'daily_budget'
                             when r.job_revision < r.details_revision then null
                             else j.last_error end,
           steps      = case when not r.budget_denied and r.job_revision < r.details_revision
                             then '{}'::jsonb else j.steps end,
           payload    = case when r.details_revision is not null
                               and not r.budget_denied
                               and (j.payload->>'details_revision' is null or r.job_revision < r.details_revision)
                             then j.payload || jsonb_build_object(
                               'details_revision', greatest(r.job_revision, r.details_revision))
                             else j.payload end
      from ready r
     where j.id = r.id
    returning j.*
  )
  select * from transitioned where status = 'running';
$fn$;

create or replace function public.jobs_sync_enrichment()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_revision int;
begin
  if new.type <> 'enrich' or new.session_id is null or new.status not in ('running', 'dead') then
    return new;
  end if;

  -- A budget cancellation is already reflected on the session.
  if new.status = 'dead' and new.last_error = 'daily_budget' then
    return new;
  end if;

  select * into v_session from public.sessions where id = new.session_id for no key update;
  if not found or v_session.status <> 'active'
     or v_session.enrichment_status not in ('queued', 'processing') then
    return new;
  end if;

  -- A snapshot read after a save may have newer inputs than the claim.
  -- Use the checkpoint only for jobs claimed before revision tagging existed.
  -- Legacy running jobs with neither marker leave the session 'queued' only
  -- if a save superseded them.
  v_revision := coalesce(
    (new.payload->>'details_revision')::int,
    (new.steps #>> '{snapshot,session,details_revision}')::int,
    case when old.status = 'running' and v_session.enrichment_status = 'queued'
         then v_session.details_revision - 1 else v_session.details_revision end
  );

  if new.status = 'running' then
    if v_revision = v_session.details_revision then
      update public.sessions
         set enrichment_status     = 'processing',
             enrichment_started_at = coalesce(enrichment_started_at, now()),
             enrichment_attempts   = new.attempts
       where id = new.session_id;
    end if;

  elsif v_revision = v_session.details_revision then
    update public.sessions
       set enrichment_status     = 'failed',
           enrichment_last_error = new.last_error
     where id = new.session_id;

    insert into public.session_events (session_id, type, meta)
    values (new.session_id, 'enrichment_failed',
            jsonb_build_object('job_id', new.id, 'attempts', new.attempts));

  else
    update public.sessions
       set enrichment_status = 'queued', enrichment_last_error = null
     where id = new.session_id;

    insert into public.jobs(type, session_id, user_id, payload)
    values ('enrich', new.session_id, v_session.user_id,
            jsonb_build_object('details_revision', v_session.details_revision))
    on conflict (session_id, type) where status in ('queued', 'running') do nothing;
  end if;

  return new;
end
$fn$;

-- Single-job transitions take the session lock first, matching save, void and
-- delete. Once both rows are locked the worker guard still decides ownership.
create or replace function public.complete_job(p_job_id uuid, p_worker text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  select s.* into v_session
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  -- A save after complete_enrichment may have found this job still running.
  -- Reuse its slot and drop the checkpoints from the finished revision.
  if v_session.status = 'active' and v_session.enrichment_status = 'queued' then
    update public.jobs j
       set status = 'queued',
           payload = j.payload || jsonb_build_object('details_revision', v_session.details_revision),
           steps = '{}'::jsonb,
           attempts = 0,
           run_after = now(),
           locked_at = null,
           locked_by = null,
           last_error = null
     where id = p_job_id and locked_by = p_worker and status = 'running'
       and coalesce((j.payload->>'details_revision')::int,
                    (j.steps #>> '{snapshot,session,details_revision}')::int,
                    v_session.details_revision - 1) < v_session.details_revision;

    if found then return true; end if;
  end if;

  update public.jobs
     set status = 'succeeded', locked_at = null, last_error = null
   where id = p_job_id and locked_by = p_worker and status = 'running';

  return found;
end
$fn$;

create or replace function public.restart_job(p_job_id uuid, p_worker text)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_budget_denied boolean;
begin
  select s.* into v_session
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  v_budget_denied := coalesce(v_session.enrichment_last_error = 'daily_budget', false);

  update public.jobs j
     set status    = case when v_budget_denied then 'dead' else 'queued' end,
         payload   = case when v_session.id is not null and not v_budget_denied
                          then j.payload || jsonb_build_object('details_revision', v_session.details_revision)
                          else j.payload end,
         steps     = case when v_budget_denied then j.steps else '{}'::jsonb end,
         -- A same-revision release keeps the attempts already spent on it.
         attempts  = case when j.type <> 'enrich' then greatest(j.attempts - 1, 0)
                          when not v_budget_denied
                           and coalesce((j.payload->>'details_revision')::int,
                                        (j.steps #>> '{snapshot,session,details_revision}')::int)
                               <> v_session.details_revision then 0
                          else j.attempts end,
         run_after = now(),
         locked_at = null,
         locked_by = null,
         last_error = case when v_budget_denied then 'daily_budget' else j.last_error end
   where id = p_job_id and locked_by = p_worker and status = 'running';

  return found;
end
$fn$;

create or replace function public.yield_job(p_job_id uuid, p_worker text, p_delay_seconds int default 0)
returns boolean
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_budget_denied boolean;
begin
  select s.enrichment_last_error = 'daily_budget' into v_budget_denied
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  update public.jobs
     set status    = case when v_budget_denied then 'dead' else 'queued' end,
         attempts  = case when v_budget_denied then attempts else greatest(attempts - 1, 0) end,
         run_after = now() + make_interval(secs => greatest(p_delay_seconds, 0)),
         locked_at = null,
         locked_by = null,
         last_error = case when v_budget_denied then 'daily_budget' else last_error end
   where id = p_job_id and locked_by = p_worker and status = 'running';

  return found;
end
$fn$;

create or replace function public.fail_job(
  p_job_id uuid, p_worker text, p_error text, p_retry_in_seconds int
) returns text
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_budget_denied boolean;
  v_status text;
begin
  select s.enrichment_last_error = 'daily_budget' into v_budget_denied
    from public.sessions s join public.jobs j on j.session_id = s.id
   where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'enrich'
   for no key update of s;

  update public.jobs
     set status     = case
                        when v_budget_denied or p_retry_in_seconds is null or attempts >= max_attempts
                          then 'dead'
                        else 'queued'
                      end,
         run_after  = now() + make_interval(secs => coalesce(p_retry_in_seconds, 0)),
         last_error = case when v_budget_denied then 'daily_budget' else left(p_error, 2000) end,
         locked_at  = null,
         locked_by  = null
   where id = p_job_id and locked_by = p_worker and status = 'running'
  returning status into v_status;

  return v_status;
end
$fn$;

create or replace function public.reap_jobs(p_stale_after_seconds int)
returns table (job_id uuid, job_type text, outcome text)
language sql
set search_path = public, pg_temp
as $fn$
  with candidates as materialized (
    select id, type, session_id from public.jobs
     where status = 'running'
       and locked_at < now() - make_interval(secs => p_stale_after_seconds)
     for update skip locked
  ), ready as materialized (
    select c.id, s.enrichment_last_error = 'daily_budget' as budget_denied
      from candidates c
      left join lateral (
        select id, enrichment_last_error from public.sessions
         where id = c.session_id and c.type = 'enrich'
         for no key update skip locked
      ) s on true
     where c.type <> 'enrich' or c.session_id is null or s.id is not null
  )
  update public.jobs j
     set status     = case when r.budget_denied or j.attempts >= j.max_attempts then 'dead' else 'queued' end,
         run_after  = now(),
         last_error = case when r.budget_denied then 'daily_budget'
                           else concat_ws(' | ', j.last_error,
                               'reaped: worker lock expired after ' || p_stale_after_seconds || 's')
                      end,
         locked_at  = null,
         locked_by  = null
    from ready r
   where j.id = r.id
  returning j.id, j.type, j.status;
$fn$;
