-- BEGIN ROLLBACK
-- drop table if exists public.rep_setup;
-- END ROLLBACK

set local lock_timeout = '5s';

-- First-time setup: how far a rep has got, and what their website suggested.
-- Read and written only while ONBOARDING_ENABLED is on. Additive: old code never touches it.
-- A rep with no row and an account already in use is never sent through setup (needsWelcome in
-- lib/rep/onboarding.ts), so nothing is backfilled.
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
