-- T-068: a few public professional facts about a lead, fetched in the background
-- from the lead's LinkedIn profile link (through Apify) and shown to the owning rep
-- only. One row per session. Saving a lead never waits on it.
--
-- Stores only: the profile's display name (for the match check), and a small facts
-- object { title, company, headline, roles[{title, company}], country }. Never an
-- email, a phone number or the provider's raw answer.
--
-- Rollback: drop function public.enqueue_profile_fetch(uuid, uuid, text),
-- public.remove_lead_profile(uuid, uuid);
-- delete from public.jobs where type = 'profile_fetch'; drop table public.lead_profile.
-- jobs.type has no check constraint, so 'profile_fetch' needs no change there.
--
-- Access: the app reads and writes through the service role only; API roles hold no
-- grant (T-017). The owner-read policy below is the backstop if a grant ever returns:
-- the owning rep could then read their own rows and nothing else. Deleting a
-- session (rep delete, prospect "remove my details", retention purge) cascades here.

-- Its foreign keys briefly lock sessions and auth.users: give up rather than queue behind a long transaction.
set local lock_timeout = '5s';

create table public.lead_profile (
  id           uuid primary key default gen_random_uuid(),
  session_id   uuid not null unique references public.sessions(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  -- Canonical lower-case https://www.linkedin.com/in/<slug>. Also the 30-day cache key.
  url          text not null
               check (url ~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]+$' and char_length(url) <= 300),
  removed_urls text[] not null default '{}',
  status       text not null default 'queued'
               check (status in ('queued','done','not_matched','error','skipped','removed')),
  profile_name text check (profile_name is null or char_length(profile_name) <= 200),
  facts        jsonb not null default '{}'
               check (jsonb_typeof(facts) = 'object' and octet_length(facts::text) <= 4000),
  evidence     text check (evidence is null or char_length(evidence) <= 200),
  cost_usd     numeric(8,4) not null default 0,
  fetched_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- "Never look up the same link twice in 30 days": find a finished lookup by link.
create index lead_profile_cache on public.lead_profile (url, fetched_at desc)
  where status = 'done';
create index lead_profile_user on public.lead_profile (user_id);

create trigger lead_profile_set_updated_at
  before update on public.lead_profile
  for each row execute function public.set_updated_at();

alter table public.lead_profile enable row level security;
revoke all on public.lead_profile from public, anon, authenticated;
grant all on public.lead_profile to service_role;

create policy lead_profile_owner_read on public.lead_profile
  for select to authenticated
  using (user_id = (select auth.uid()));

-- Queues a lookup for a session's LinkedIn link: the row and its job in one
-- transaction, under the session lock. Returns true when a job is (still) queued.
-- The same link is never queued twice for a session once it has an outcome, and a
-- changed link resets the row. The daily cap and the cache are applied by the worker
-- just before it would call the provider, so a save never waits on either.
create function public.enqueue_profile_fetch(
  p_session_id uuid,
  p_user_id    uuid,
  p_url        text
) returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  r public.lead_profile;
  v_current text;
  v_slug text;
begin
  perform public.lock_session(p_session_id);

  select lower(linkedin_url) into v_current from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  -- The link may have been edited again since this call was made (the call runs after the
  -- save's response). Under the lock, only the session's CURRENT link is queued; the newer
  -- save queues its own.
  -- Match canonicalProfileUrl: lower-case HTTPS LinkedIn links with a single profile slug.
  v_slug := (regexp_match(v_current, '^[[:space:]]*https://(?:[a-z0-9._-]+\.)?linkedin\.com(?::[0-9]+)?/in/([a-z0-9_%-]+)/?(?:[?#].*)?[[:space:]]*$'))[1];
  if v_slug is null or 'https://www.linkedin.com/in/' || v_slug <> p_url then
    return false;
  end if;

  select * into r from public.lead_profile where session_id = p_session_id;
  if found then
    if p_url = any(r.removed_urls) or (r.url = p_url and r.status <> 'queued') then
      return false;
    end if;
    if r.url <> p_url then
      update public.lead_profile
         set url = p_url, status = 'queued', profile_name = null, facts = '{}',
             evidence = null, cost_usd = 0, fetched_at = null
       where session_id = p_session_id;
    end if;
  else
    insert into public.lead_profile(session_id, user_id, url)
    values (p_session_id, p_user_id, p_url);
  end if;

  insert into public.jobs(type, session_id, user_id)
  values ('profile_fetch', p_session_id, p_user_id)
  on conflict do nothing;
  return true;
end $fn$;

revoke execute on function public.enqueue_profile_fetch(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.enqueue_profile_fetch(uuid, uuid, text) to service_role;

-- Record the current row's URL and erase its facts atomically with respect to enqueue.
create function public.remove_lead_profile(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session(p_session_id);
  update public.lead_profile
     set status = 'removed', facts = '{}', profile_name = null, evidence = 'removed by rep',
         removed_urls = case when url = any(removed_urls) then removed_urls
                             else array_append(removed_urls, url) end
   where session_id = p_session_id and user_id = p_user_id;
  return found;
end $fn$;

revoke execute on function public.remove_lead_profile(uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_lead_profile(uuid, uuid) to service_role;
