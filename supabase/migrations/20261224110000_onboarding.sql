-- BEGIN ROLLBACK
-- drop function if exists public.save_rep_offers(uuid, jsonb, text, text[], uuid);
-- drop table if exists public.rep_setup;
-- END ROLLBACK

set local lock_timeout = '5s';

-- First-time setup: how far a rep has got, and what their website suggested.
-- Read and written only while ONBOARDING_ENABLED is on. Additive: old code never touches it.
-- Pre-existing accounts keep their entry point.
--
--   step, finished_at   where to reopen the four screens; finished_at set = never shown again.
--   practice            whether Today offers the made-up practice person. That person is NOT stored:
--                       no session, card, event or job exists for them, so nothing that counts,
--                       lists, exports, searches or sends can ever reach them. Only this word is kept.
--   site_*              the rep's own company website, and drafts read from it. A draft is private
--                       until the rep taps Keep, which copies it to business_profiles or
--                       knowledge_base and clears it here.
create table public.rep_setup (
  user_id         uuid primary key references auth.users(id) on delete cascade,
  step            smallint not null default 0 check (step between 0 and 3),
  finished_at     timestamptz,
  practice        text not null default 'ready' check (practice in ('ready', 'done', 'removed')),
  site_url        text check (site_url is null
                              or (site_url like 'https://%' and char_length(site_url) <= 300)),
  site_status     text check (site_status in ('reading', 'ready', 'empty', 'failed', 'kept')),
  site_started_at timestamptz,
  site_drafts     jsonb check (site_drafts is null
                               or (jsonb_typeof(site_drafts) = 'object'
                                   and octet_length(site_drafts::text) <= 20000)),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create trigger rep_setup_set_updated_at
  before update on public.rep_setup
  for each row execute function public.set_updated_at();

alter table public.rep_setup enable row level security;

create policy rep_setup_owner on public.rep_setup
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Only the server's service client reads or writes this table (see 20261204090000).
revoke all on table public.rep_setup from public, anon, authenticated;
grant select, insert, update, delete on table public.rep_setup to service_role;

insert into public.rep_setup (user_id, step, finished_at, practice)
select id, 3, now(), 'removed' from auth.users
on conflict (user_id) do nothing;

-- The prospect-page migration owns headline, price and is_default. PL/pgSQL
-- prepares these statements at first call.
create function public.save_rep_offers(
  p_user_id uuid,
  p_cards jsonb,
  p_default text,
  p_topics text[],
  p_remove uuid default null
) returns void
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_card record;
  v_default uuid;
  v_current uuid;
  v_started_at timestamptz := clock_timestamp();
begin
  perform pg_advisory_xact_lock(hashtextextended('rep_offers:' || p_user_id::text, 0));

  select id into v_current from public.playbook_entries
    where user_id = p_user_id and is_default
    order by created_at, id limit 1;

  if p_remove is not null then
    delete from public.playbook_entries where user_id = p_user_id and id = p_remove;
  end if;

  if p_topics is not null then
    insert into public.playbook_entries (user_id, problem, created_at)
    select p_user_id, topic, v_started_at + position * interval '1 millisecond'
    from unnest(p_topics) with ordinality as wanted(topic, position)
    on conflict (user_id, lower(problem)) do nothing;

    delete from public.playbook_entries as entry
    where user_id = p_user_id and not exists (
      select from unnest(p_topics) as wanted(topic) where lower(wanted.topic) = lower(entry.problem)
    ) and why is null and cardinality(checks) = 0 and resource_url is null
      and headline is null and price is null and not is_default;
  end if;

  for v_card in
    select * from jsonb_to_recordset(p_cards)
      as card(topic text, headline text, price text, example text, steps text[])
  loop
    insert into public.playbook_entries (user_id, problem, headline, price, resource_url, checks)
    values (p_user_id, v_card.topic, nullif(v_card.headline, ''), nullif(v_card.price, ''),
      nullif(v_card.example, ''), v_card.steps)
    on conflict (user_id, lower(problem)) do update set
      headline = excluded.headline, price = excluded.price,
      resource_url = excluded.resource_url, checks = excluded.checks;
  end loop;

  select id into v_default from public.playbook_entries
    where user_id = p_user_id
      and (headline is not null or price is not null or resource_url is not null or cardinality(checks) > 0)
    order by coalesce(lower(problem) = lower(p_default), false) desc,
      coalesce(id = v_current, false) desc, created_at, id
    limit 1;

  update public.playbook_entries set is_default = false
    where user_id = p_user_id and is_default and id is distinct from v_default;
  update public.playbook_entries set is_default = true
    where user_id = p_user_id and id = v_default and not is_default;
end;
$fn$;

revoke execute on function public.save_rep_offers(uuid, jsonb, text, text[], uuid)
  from public, anon, authenticated;
grant execute on function public.save_rep_offers(uuid, jsonb, text, text[], uuid) to service_role;
