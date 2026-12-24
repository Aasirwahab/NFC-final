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
  budget_day date,
  requires_profile_confirmation boolean not null default false,
  check ((email is not null) = (status in ('found', 'accepted')))
);
create index lead_email_finder_rep on public.lead_email_finder(user_id);
create index lead_email_finder_job on public.lead_email_finder(job_id);
create index lead_email_finder_rep_cache
  on public.lead_email_finder(user_id, name_key, domain, checked_at desc)
  where status in ('found', 'accepted', 'none');

-- Store only an irreversible identity key, scoped to the rep and erased with their account.
create table public.email_finder_suppressions (
  user_id uuid not null references auth.users(id) on delete cascade,
  identity_hash text not null,
  primary key (user_id, identity_hash)
);

-- One daily allowance per rep, with no lead identity or address in the counter.
create table public.email_finder_budget (
  user_id uuid primary key references auth.users(id) on delete cascade,
  day date not null,
  calls integer not null
);

alter table public.lead_email_finder enable row level security;
alter table public.email_finder_budget enable row level security;
alter table public.email_finder_suppressions enable row level security;
revoke all on public.lead_email_finder, public.email_finder_budget, public.email_finder_suppressions from public, anon, authenticated;
grant select, insert, update, delete on public.lead_email_finder, public.email_finder_budget, public.email_finder_suppressions to service_role;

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

create function public.email_finder_identity_hash(p_name_key text, p_domain text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(p_name_key || chr(31) || p_domain, 'UTF8')), 'hex');
$$;

create function public.email_finder_suppressed(p_user_id uuid, p_name_key text, p_domain text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.email_finder_suppressions
    where user_id = p_user_id
      and identity_hash = public.email_finder_identity_hash(p_name_key, p_domain)
  );
$$;

-- The rep explicitly confirmed this stored profile against this lead identity.
alter table public.lead_profile add column finder_confirmation jsonb;

create function public.clear_finder_profile_confirmation() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and (new.status, new.url, new.profile_name)
      is not distinct from (old.status, old.url, old.profile_name) then
    return new;
  end if;
  delete from public.lead_email_finder where session_id = old.session_id
    and requires_profile_confirmation and status <> 'removed';
  if tg_op = 'DELETE' then return old; end if;
  new.finder_confirmation := null;
  return new;
end $$;

create trigger clear_finder_profile_confirmation
before update of status, url, profile_name or delete on public.lead_profile
for each row execute function public.clear_finder_profile_confirmation();

create function public.has_finder_profile_confirmation(p_session public.sessions)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.lead_profile p
    where p.session_id = p_session.id and p.user_id = p_session.user_id and p.status = 'done'
      and p.finder_confirmation =
        jsonb_build_array(p_session.prospect_name, p_session.prospect_company,
                          p_session.prospect_website, p_session.linkedin_url)
  );
$$;

-- To undo this integration, remove autopilot_on_finder_change and restore
-- autopilot_rep_email's original definition before dropping the finder table.
create or replace function public.autopilot_rep_email(p_session public.sessions)
returns text language sql stable set search_path = public, pg_temp as $$
  select coalesce(nullif(btrim(p_session.prospect_email), ''), (
    select f.email from public.lead_email_finder f
    where f.session_id = p_session.id and f.user_id = p_session.user_id
      and f.status = 'accepted'
      and (not f.requires_profile_confirmation or public.has_finder_profile_confirmation(p_session))
  ));
$$;

-- Acceptance and removal do not bump the session revision. Replan at either boundary.
create function public.autopilot_on_finder_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE'
    and (old.status = 'accepted', old.email) is not distinct from (new.status = 'accepted', new.email)
  then return null; end if;
  if (old.status = 'accepted' or (tg_op = 'UPDATE' and new.status = 'accepted'))
    and exists (select 1 from public.autopilot_settings where user_id = old.user_id and enabled)
    and exists (select 1 from public.sessions where id = old.session_id
                and status = 'active' and erasure_requested_at is null)
  then
    perform public.autopilot_queue_plan(old.session_id, old.user_id, 'first', now());
    if exists (select 1 from public.autopilot_sends where session_id = old.session_id
               and kind = 'nudge' and state in ('planned', 'held')) then
      perform public.autopilot_queue_plan(old.session_id, old.user_id, 'nudge', now());
    end if;
  end if;
  return null;
end $$;
create trigger autopilot_on_finder_change after update of status, email or delete
on public.lead_email_finder for each row execute function public.autopilot_on_finder_change();
revoke execute on function public.autopilot_on_finder_change() from public, anon, authenticated;

create function public.enqueue_email_finder(
  p_session_id uuid, p_user_id uuid, p_revision integer, p_name text,
  p_website text, p_name_key text, p_domain text, p_require_profile boolean default false
) returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  v_job uuid;
  v_budget_day date;
begin
  perform pg_advisory_xact_lock(hashtextextended('email-finder:' || p_user_id::text, 0));
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null and details_revision > 0
      and details_revision = p_revision and prospect_name = p_name
      and prospect_website = p_website
      and (not p_require_profile or public.has_finder_profile_confirmation(s))
      and public.email_finder_missing_email(s)
    for update;
  if not found or public.email_finder_suppressed(p_user_id, p_name_key, p_domain) then
    return false;
  end if;
  -- Suppression is keyed to the rejected identity, so a corrected identity can supersede its row.
  -- A failed worker also leaves its identity available for another confirmed retry.
  delete from public.lead_email_finder f
    where f.session_id = p_session_id and (f.status = 'removed' or (
      f.status = 'queued' and not exists (
        select 1 from public.jobs j where j.id = f.job_id and j.status in ('queued', 'running')
      )
    ))
    returning case when f.name_key = p_name_key and f.domain = p_domain then f.budget_day end
    into v_budget_day;
  if exists (select 1 from public.lead_email_finder where session_id = p_session_id) then
    return false;
  end if;

  -- Supersede an older job whose identity was invalidated by an edit.
  update public.jobs set status = 'dead', last_error = 'finder_identity_changed',
      locked_by = null, locked_at = null
    where session_id = p_session_id and type = 'email_finder' and status in ('queued', 'running');
  insert into public.jobs(type, session_id, user_id)
    values ('email_finder', p_session_id, p_user_id) returning id into v_job;
  insert into public.lead_email_finder(
    session_id, user_id, job_id, name_key, domain, status, requires_profile_confirmation, budget_day
  ) values (p_session_id, p_user_id, v_job, p_name_key, p_domain, 'queued', p_require_profile, v_budget_day);
  return true;
end $$;

-- The last database operation before an outbound call. Retries share this job’s daily slot.
create function public.reserve_email_finder(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_attempt integer
) returns text language plpgsql set search_path = public, pg_temp as $$
declare
  v_session public.sessions;
  v_finder public.lead_email_finder;
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
begin
  perform pg_advisory_xact_lock(hashtextextended('email-finder:' || p_user_id::text, 0));
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found then return null; end if;
  select f.* into v_finder from public.lead_email_finder f join public.jobs j on j.id = f.job_id
    where f.session_id = p_session_id and f.user_id = p_user_id and f.job_id = p_job_id
      and f.status = 'queued' and j.status = 'running' and j.attempts = p_attempt;
  if not found or public.email_finder_suppressed(p_user_id, v_finder.name_key, v_finder.domain)
    or (v_finder.requires_profile_confirmation and not public.has_finder_profile_confirmation(v_session)) then
    return null;
  end if;
  if v_finder.budget_day = v_today then return v_session.prospect_name; end if;

  insert into public.email_finder_budget(user_id, day, calls) values (p_user_id, v_today, 1)
  on conflict (user_id) do update
    set day = v_today, calls = case when email_finder_budget.day < v_today
                                  then 1 else email_finder_budget.calls + 1 end
    where email_finder_budget.day < v_today or email_finder_budget.calls < 30;
  if not found then return ''; end if;
  update public.lead_email_finder set budget_day = v_today where session_id = p_session_id;
  return v_session.prospect_name;
end $$;

create function public.finish_email_finder(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_attempt integer,
  p_email text, p_checked_at timestamptz
) returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  v_session public.sessions;
begin
  perform pg_advisory_xact_lock(hashtextextended('email-finder:' || p_user_id::text, 0));
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found or p_checked_at is null then return false; end if;
  update public.lead_email_finder
    set status = case when p_email is null then 'none' else 'found' end,
        email = p_email, provider = 'anymailfinder', checked_at = p_checked_at
    where session_id = p_session_id and user_id = p_user_id and job_id = p_job_id
      and status = 'queued'
      and (not requires_profile_confirmation or public.has_finder_profile_confirmation(v_session))
      and not public.email_finder_suppressed(p_user_id, name_key, domain)
      and exists (
        select 1 from public.jobs where id = p_job_id and status = 'running' and attempts = p_attempt
      );
  return found;
end $$;

create function public.review_found_email(
  p_session_id uuid, p_user_id uuid, p_job_id uuid, p_use boolean
) returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  v_name_key text;
  v_domain text;
begin
  perform pg_advisory_xact_lock(hashtextextended('email-finder:' || p_user_id::text, 0));
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions s
    where id = p_session_id and user_id = p_user_id and status = 'active'
      and erasure_requested_at is null
      and public.email_finder_missing_email(s)
    for update;
  if not found then return false; end if;
  if p_use then
    update public.lead_email_finder set status = 'accepted'
    where session_id = p_session_id and user_id = p_user_id and job_id = p_job_id
      and status in ('found', 'accepted');
    return found;
  end if;

  select name_key, domain into v_name_key, v_domain from public.lead_email_finder
    where session_id = p_session_id and user_id = p_user_id and job_id = p_job_id
      and status in ('found', 'accepted');
  if not found then return false; end if;

  insert into public.email_finder_suppressions(user_id, identity_hash)
    values (p_user_id, public.email_finder_identity_hash(v_name_key, v_domain))
    on conflict do nothing;
  -- Remove the address from any other cached suggestions for this identity too.
  update public.lead_email_finder
    set status = 'removed', email = null, name_key = null, domain = null,
      provider = null, checked_at = null, job_id = null, budget_day = null
    where user_id = p_user_id and name_key = v_name_key and domain = v_domain;
  return true;
end $$;

revoke execute on function public.clear_stale_found_email(),
  public.email_finder_missing_email(public.sessions),
  public.email_finder_suppressed(uuid,text,text),
  public.email_finder_identity_hash(text,text),
  public.enqueue_email_finder(uuid,uuid,integer,text,text,text,text,boolean),
  public.clear_finder_profile_confirmation(),
  public.has_finder_profile_confirmation(public.sessions),
  public.reserve_email_finder(uuid,uuid,uuid,integer),
  public.finish_email_finder(uuid,uuid,uuid,integer,text,timestamptz),
  public.review_found_email(uuid,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.clear_stale_found_email(),
  public.email_finder_missing_email(public.sessions),
  public.email_finder_suppressed(uuid,text,text),
  public.email_finder_identity_hash(text,text),
  public.enqueue_email_finder(uuid,uuid,integer,text,text,text,text,boolean),
  public.clear_finder_profile_confirmation(),
  public.has_finder_profile_confirmation(public.sessions),
  public.reserve_email_finder(uuid,uuid,uuid,integer),
  public.finish_email_finder(uuid,uuid,uuid,integer,text,timestamptz),
  public.review_found_email(uuid,uuid,uuid,boolean) to service_role;
