-- Suggestions stay outside the contact fields and disappear with the session.
create table public.lead_email_finder (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete set null,
  name_key text,
  domain text,
  status text not null check (status in ('queued', 'found', 'none', 'accepted', 'removed')),
  email text,
  provider text,
  checked_at timestamptz,
  check ((email is not null) = (status in ('found', 'accepted')))
);
create index lead_email_finder_rep on public.lead_email_finder(user_id);
create index lead_email_finder_job on public.lead_email_finder(job_id);
create index lead_email_finder_rep_cache
  on public.lead_email_finder(user_id, name_key, domain, checked_at desc)
  where status in ('found', 'accepted', 'none');

-- One counter row per rep, with no lead identity or address in the counter.
create table public.email_finder_budget (
  user_id uuid primary key references auth.users(id) on delete cascade,
  day date not null,
  calls integer not null
);

alter table public.lead_email_finder enable row level security;
alter table public.email_finder_budget enable row level security;
revoke all on public.lead_email_finder, public.email_finder_budget from public, anon, authenticated;
grant select, insert, update, delete on public.lead_email_finder, public.email_finder_budget to service_role;

create function public.clear_stale_found_email() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.prospect_name is distinct from old.prospect_name
     or new.prospect_company is distinct from old.prospect_company
     or new.prospect_website is distinct from old.prospect_website
     or new.linkedin_url is distinct from old.linkedin_url
     or nullif(btrim(new.prospect_email), '') is not null
     or nullif(btrim(new.prospect_submitted_email), '') is not null
     or new.status <> 'active' or new.erasure_requested_at is not null then
    delete from public.lead_email_finder where session_id = new.id and status <> 'removed';
  end if;
  return new;
end $$;

create trigger clear_stale_found_email
after update of prospect_name, prospect_company, prospect_website, linkedin_url,
  prospect_email, prospect_submitted_email, status, erasure_requested_at on public.sessions
for each row execute function public.clear_stale_found_email();

-- A callback request can supply an address without updating the session contact fields.
create function public.email_finder_missing_email(p_session public.sessions)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select nullif(btrim(p_session.prospect_email), '') is null
    and nullif(btrim(p_session.prospect_submitted_email), '') is null
    and not exists (
      select 1 from public.prospect_requests r
      where r.session_id = p_session.id and r.channel = 'email'
    )
    and not exists (
      select 1 from public.card_leads l where l.session_id = p_session.id
    );
$$;

create function public.enqueue_email_finder(
  p_session_id uuid, p_user_id uuid, p_revision integer, p_name text,
  p_website text, p_name_key text, p_domain text
) returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  v_job uuid;
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null and details_revision > 0
      and details_revision = p_revision and prospect_name = p_name
      and prospect_website = p_website
      and public.email_finder_missing_email(s)
    for update;
  if not found or exists (select 1 from public.lead_email_finder where session_id = p_session_id) then
    return false;
  end if;

  -- Supersede an older job whose identity was invalidated by an edit.
  update public.jobs set status = 'dead', last_error = 'finder_identity_changed',
      locked_by = null, locked_at = null
    where session_id = p_session_id and type = 'email_finder' and status in ('queued', 'running');
  insert into public.jobs(type, session_id, user_id)
    values ('email_finder', p_session_id, p_user_id) returning id into v_job;
  insert into public.lead_email_finder(session_id, user_id, job_id, name_key, domain, status)
    values (p_session_id, p_user_id, v_job, p_name_key, p_domain, 'queued');
  return true;
end $$;

-- The last database operation before an outbound call. A retry reserves again.
create function public.reserve_email_finder(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_attempt integer
) returns text language plpgsql set search_path = public, pg_temp as $$
declare
  v_name text;
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
begin
  perform public.lock_session_tree(p_session_id);
  select prospect_name into v_name from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found or not exists (
    select 1 from public.lead_email_finder f join public.jobs j on j.id = f.job_id
    where f.session_id = p_session_id and f.user_id = p_user_id and f.job_id = p_job_id
      and f.status = 'queued' and j.status = 'running' and j.attempts = p_attempt
  ) then return null; end if;

  insert into public.email_finder_budget(user_id, day, calls) values (p_user_id, v_today, 1)
  on conflict (user_id) do update
    set day = v_today, calls = case when email_finder_budget.day < v_today
                                  then 1 else email_finder_budget.calls + 1 end
    where email_finder_budget.day < v_today or email_finder_budget.calls < 30;
  if found then return v_name; end if;
  return '';
end $$;

create function public.finish_email_finder(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_attempt integer,
  p_email text, p_checked_at timestamptz
) returns boolean language plpgsql set search_path = public, pg_temp as $$
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found then return false; end if;
  update public.lead_email_finder
    set status = case when p_email is null then 'none' else 'found' end,
        email = p_email, provider = 'anymailfinder', checked_at = p_checked_at
    where session_id = p_session_id and user_id = p_user_id and job_id = p_job_id
      and status = 'queued' and exists (
        select 1 from public.jobs where id = p_job_id and status = 'running' and attempts = p_attempt
      );
  return found;
end $$;

create function public.review_found_email(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_use boolean
) returns boolean language plpgsql set search_path = public, pg_temp as $$
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found then return false; end if;
  update public.lead_email_finder set
    status = case when p_use then 'accepted' else 'removed' end,
    email = case when p_use then email end,
    name_key = case when p_use then name_key end,
    domain = case when p_use then domain end,
    provider = case when p_use then provider end,
    checked_at = case when p_use then checked_at end,
    job_id = case when p_use then job_id end
  where session_id = p_session_id and user_id = p_user_id and job_id = p_job_id
    and status in ('found', 'accepted');
  return found;
end $$;

revoke execute on function public.clear_stale_found_email(),
  public.email_finder_missing_email(public.sessions),
  public.enqueue_email_finder(uuid,uuid,integer,text,text,text,text),
  public.reserve_email_finder(uuid,uuid,uuid,integer),
  public.finish_email_finder(uuid,uuid,uuid,integer,text,timestamptz),
  public.review_found_email(uuid,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.clear_stale_found_email(),
  public.email_finder_missing_email(public.sessions),
  public.enqueue_email_finder(uuid,uuid,integer,text,text,text,text),
  public.reserve_email_finder(uuid,uuid,uuid,integer),
  public.finish_email_finder(uuid,uuid,uuid,integer,text,timestamptz),
  public.review_found_email(uuid,uuid,uuid,boolean) to service_role;
