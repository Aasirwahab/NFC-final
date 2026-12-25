-- BEGIN ROLLBACK (set TEAMS_ENABLED=false first; no lead, event or card is changed by this file or its rollback)
-- drop trigger users_team_invites on auth.users;
-- drop function public.users_team_invites(), public.team_purge_invites(), public.team_master(boolean);
-- drop function public.autopilot_claim_send(uuid,uuid,integer,integer,text,uuid,text,uuid,boolean,text);
-- alter function public.autopilot_claim_send_core(uuid,uuid,integer,integer,text,uuid,text,uuid,boolean,text) rename to autopilot_claim_send;
-- grant execute on function public.autopilot_claim_send(uuid,uuid,integer,integer,text,uuid,text,uuid,boolean,text) to service_role;
-- drop trigger autopilot_sends_team_left on public.autopilot_sends;
-- drop trigger sessions_team_capture on public.sessions;
-- drop function public.autopilot_sends_team_left(), public.sessions_team_capture();
-- drop function public.team_report_open(text), public.team_report_unshare(uuid,uuid), public.team_report_share(uuid,uuid,text,text[]);
-- drop function public.team_stand_cost(uuid,uuid,numeric,text), public.team_report(uuid,uuid), public.team_report_rows(uuid);
-- drop function public.team_events_for(uuid), public.team_event_state(uuid,uuid), public.team_share_event(uuid,uuid,boolean);
-- drop function public.team_remove(uuid,uuid), public.team_join(uuid,text), public.team_invite_preview(text,text);
-- drop function public.team_invite_cancel(uuid,uuid), public.team_invite(uuid,text,text,text), public.team_mine(uuid);
-- drop function public.team_email_allowed(text,boolean), public.team_staff_switch(uuid,boolean), public.team_staff_create(text,text);
-- drop function public.team_reachable(text,text,text,text,text), public.team_counts_from(public.sessions,timestamptz), public.team_lock_leads(uuid[]);
-- drop function public.team_link_event(uuid,uuid), public.team_live_lead(public.sessions), public.team_manager_of(uuid,uuid), public.team_active(uuid);
-- drop table public.team_report_links, public.team_leads, public.team_event_links, public.team_events;
-- drop table public.team_invites, public.team_members, public.teams, public.team_switch;
-- END ROLLBACK

-- Teams: a manager's report for an event several reps work.
--
-- HOW A TEAM EVENT WORKS: nothing about capture changes. Every rep keeps their OWN event row and their
-- own leads. A `team_events` row is the shared event; `team_event_links` ties each rep's event row to
-- it; `team_leads` lists the leads that count for the team. A lead joins that list in two ways only:
--   1. it is saved in a linked event, certainly after the event was linked, by an active member
--      (trigger; team_counts_from says what is certain when a phone supplied the time);
--   2. the rep adds the earlier people of their own event themselves (team_share_event).
-- Everything else a rep has stays invisible to the team. `sessions.user_id` never changes.
--
-- WHAT A MANAGER GETS: team_report returns one row per lead with no lead id, name, company, note, typed
-- topic, message, email, phone or link: only whether they can be reached. A shared link gets totals,
-- the cost per meeting and the topics its manager approved.
--
-- ACCESS: RLS is on with no policies, and the browser roles hold no grants. Only the service role
-- calls these functions. Each takes the signed-in user's id and checks CURRENT membership and the
-- team's switch itself, so removing someone takes effect on their next request.
--
-- REMOVAL: a member's row keeps left_at, their event links go, and unsent Autopilot messages to the
-- team's leads stop. A trigger keeps them stopped. The rows in team_leads stay, so the report does too.
--
-- ERASURE AND RETENTION: team_leads cascades with the session, so an erased, deleted or purged lead
-- leaves the report by itself. Everything personal cascades with the account; the shared event itself
-- outlives whoever created it. The last-manager rule is in team_remove, not in a trigger, so it can
-- never block an account deletion.
--
-- LOCKS, in this order: the team row; every card involved, sorted; every session, sorted
-- (team_lock_leads, the order autopilot_opt_out uses); the member row; everything else. Nothing that
-- holds a card or session lock ever waits for a team row, so there is no cycle. A lead that changes
-- card between the read and the lock raises 40001 and lib/db/team.ts tries again.
-- Removal against a send: the final dispatch check takes a share lock on the member row, which
-- removal updates. One waits for the other, so nothing leaves once a removal has finished, even a
-- message planned while it ran.
-- Creating the two triggers takes SHARE ROW EXCLUSIVE on sessions and autopilot_sends for a moment.
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ tables

-- TEAMS_ENABLED as the database last heard it: SQL cannot read the app's environment. Set every minute
-- by the jobs cron (team_master) and whenever staff switch a team. Off until then, and only capture
-- needs it: everything else is asked for by the app, which checks the variable itself.
create table public.team_switch (
  only_row boolean primary key default true check (only_row),
  is_on    boolean not null default false
);
insert into public.team_switch default values;

create table public.teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  -- Staff turn this on. Off: no screen, no report, no shared link, and no new lead is counted.
  enabled    boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.team_members (
  team_id   uuid not null references public.teams(id) on delete cascade,
  user_id   uuid not null references auth.users(id) on delete cascade,
  role      text not null check (role in ('manager', 'rep')),
  joined_at timestamptz not null default now(),
  left_at   timestamptz,
  primary key (team_id, user_id)
);
create unique index team_members_one_active on public.team_members(user_id) where left_at is null;
create index team_members_user on public.team_members(user_id);

create table public.team_invites (
  id          uuid primary key default gen_random_uuid(),
  team_id     uuid not null references public.teams(id) on delete cascade,
  -- Cleared once accepted: from then on the account says who it is.
  email       text check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  role        text not null check (role in ('manager', 'rep')),
  -- SHA-256 of the token. The token itself exists only in the link.
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by  uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete cascade,
  revoked_at  timestamptz,
  constraint team_invites_email_until_accepted check ((email is null) = (accepted_at is not null))
);
create unique index team_invites_one_open on public.team_invites(team_id, email)
  where accepted_at is null and revoked_at is null;
create index team_invites_team on public.team_invites(team_id, created_at);
create index team_invites_email on public.team_invites(email);
create index team_invites_invited_by on public.team_invites(invited_by);
create index team_invites_accepted_by on public.team_invites(accepted_by);

create table public.team_events (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references public.teams(id) on delete cascade,
  name       text not null,
  event_date date,
  location   text,
  -- Typed by a manager. Null: not entered. Never zero, so a cost per meeting is never zero either.
  stand_cost numeric(12, 2) check (stand_cost > 0),
  currency   text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now()
);
create index team_events_team on public.team_events(team_id, event_date desc);

create table public.team_event_links (
  event_id      uuid primary key references public.events(id) on delete cascade,
  team_event_id uuid not null references public.team_events(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  linked_at     timestamptz not null default now()
);
create index team_event_links_event on public.team_event_links(team_event_id);
create index team_event_links_user on public.team_event_links(user_id);

create table public.team_leads (
  session_id    uuid primary key references public.sessions(id) on delete cascade,
  team_event_id uuid not null references public.team_events(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  added_at      timestamptz not null default now()
);
create index team_leads_event on public.team_leads(team_event_id);
create index team_leads_user on public.team_leads(user_id);

create table public.team_report_links (
  id            uuid primary key default gen_random_uuid(),
  team_event_id uuid not null references public.team_events(id) on delete cascade,
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by    uuid not null references auth.users(id) on delete cascade,
  -- The topic names the manager saw and chose to show. Empty: none. A topic added later stays out.
  topics        text[] not null default '{}',
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 days',
  revoked_at    timestamptz
);
create index team_report_links_event on public.team_report_links(team_event_id);
create index team_report_links_created_by on public.team_report_links(created_by);

alter table public.team_switch       enable row level security;
alter table public.teams             enable row level security;
alter table public.team_members      enable row level security;
alter table public.team_invites      enable row level security;
alter table public.team_events       enable row level security;
alter table public.team_event_links  enable row level security;
alter table public.team_leads        enable row level security;
alter table public.team_report_links enable row level security;

revoke all on public.team_switch, public.teams, public.team_members, public.team_invites, public.team_events,
  public.team_event_links, public.team_leads, public.team_report_links from public, anon, authenticated;
grant all on public.team_switch, public.teams, public.team_members, public.team_invites, public.team_events,
  public.team_event_links, public.team_leads, public.team_report_links to service_role;

-- ------------------------------------------------------------------ helpers

-- The caller's one active membership in a team that is switched on. No row: not on a team.
create function public.team_active(p_user uuid)
returns public.team_members
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select m from public.team_members m join public.teams t on t.id = m.team_id and t.enabled
   where m.user_id = p_user and m.left_at is null;
$fn$;

-- The team of a shared event, only when the caller manages it now.
create function public.team_manager_of(p_actor uuid, p_team_event uuid)
returns uuid
language plpgsql stable security definer
set search_path = public, pg_temp
as $fn$
declare
  v_team uuid;
begin
  select e.team_id into v_team
    from public.team_events e
    join public.teams t on t.id = e.team_id and t.enabled
    join public.team_members m on m.team_id = t.id and m.user_id = p_actor
                              and m.role = 'manager' and m.left_at is null
   where e.id = p_team_event;
  if v_team is null then raise exception 'team_forbidden' using errcode = '42501'; end if;
  return v_team;
end $fn$;

-- "Met", exactly as Today and People list it (lib/db/rep.ts listSessions): live, not being erased,
-- and either on a card or saved at least once. An untouched lead is not met. A draft holding only a
-- photo has been saved once, so those screens count it and so does this.
create function public.team_live_lead(p_session public.sessions)
returns boolean
language sql stable
set search_path = public, pg_temp
as $fn$
  select p_session.status = 'active' and p_session.erasure_requested_at is null
     and (p_session.card_id is not null or p_session.details_revision > 0
          or p_session.details_completed_at is not null);
$fn$;

-- lib/capture/lead-validation.ts hasContact, so no email, phone or link leaves the database.
-- tests/integration/teams.test.ts runs both over the same values.
create function public.team_reachable(p_email text, p_phone text, p_linkedin text, p_email_2 text, p_phone_2 text)
returns boolean
language sql immutable
set search_path = public, pg_temp
as $fn$
  with raw as (
    -- JavaScript trims every Unicode space; so does this.
    select kind, btrim(regexp_replace(value,
      '[\t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', ' ', 'g')) as v
      from (values ('email', p_email), ('email', p_email_2), ('phone', p_phone), ('phone', p_phone_2),
                   ('linkedin', p_linkedin)) x(kind, value)
  ), parsed as (
    select kind, v,
           length(regexp_replace(v, '[^0-9]', '', 'g')) as digits,
           (regexp_match(v, '^https://(?:[a-z0-9-]+\.)*linkedin\.com(?::443)?/in/([^/?#\\]+)/?(?:[?#].*)?$', 'i'))[1] as slug
      from raw
  )
  select coalesce(bool_or(case kind
    when 'email' then length(v) <= 254
      and v ~ '^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$'
    when 'phone' then v ~ '^\+?[0-9 ().-]+$' and digits between 7 and 15
    -- The app measures the slug once its URL parser has percent-encoded it.
    else slug !~* '^(\.|%2e){1,2}$' and
      (select sum(case when c ~ '[ "<>`{}^]' then 3 when octet_length(c) > 1 then 3 * octet_length(c) else 1 end)
         from regexp_split_to_table(slug, '') c) <= 100
  end), false) from parsed;
$fn$;

-- From when a lead certainly belongs to an event linked at p_linked. The server times a card. A lead
-- without one ('manual') carries the phone's own time, cut back to the server's when it was ahead:
--   reached the server within five minutes: the two clocks agree, so it is believed;
--   ahead of the server: the phone's clock is wrong, and the lead may have waited on the phone for as
--     long as one may (720 hours);
--   sent later: the phone's clock is unproven, so it needs a day's distance.
-- Anything less certain stays private, and the rep can add it.
create function public.team_counts_from(p_session public.sessions, p_linked timestamptz)
returns timestamptz
language sql stable
set search_path = public, pg_temp
as $fn$
  select case
    when p_session.registered_by <> 'manual' then p_linked
    when p_session.registered_at >= p_session.created_at then p_linked + interval '720 hours'
    when p_session.registered_at < p_session.created_at - interval '5 minutes' then p_linked + interval '24 hours'
    else p_linked end;
$fn$;

-- Cards first, then sessions, each in id order: the order of autopilot_opt_out, and one lead at a time
-- of lock_session_tree. Call it before writing anything but the team row lock.
create function public.team_lock_leads(p_sessions uuid[])
returns void
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
  v_cards uuid[];
begin
  select array_agg(card_id order by id) into v_cards from public.sessions where id = any(p_sessions);
  for v_id in select distinct c from unnest(v_cards) c where c is not null order by c loop
    perform public.lock_card(v_id);
  end loop;
  for v_id in select distinct s from unnest(p_sessions) s order by s loop
    perform public.lock_session(v_id);
  end loop;
  if v_cards is distinct from
     (select array_agg(card_id order by id) from public.sessions where id = any(p_sessions)) then
    raise exception 'session_card_changed' using errcode = '40001';
  end if;
end $fn$;

-- Gives one member their own event row for a shared event: the event they already have with the same
-- name and date, or a new one. Their earlier people in it stay private.
create function public.team_link_event(p_user uuid, p_team_event uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_shared public.team_events;
  v_event uuid;
begin
  if exists (select 1 from public.team_event_links where team_event_id = p_team_event and user_id = p_user)
  then return; end if;
  select * into v_shared from public.team_events where id = p_team_event;
  select e.id into v_event from public.events e
   where e.user_id = p_user and lower(btrim(e.name)) = lower(btrim(v_shared.name))
     and e.event_date is not distinct from v_shared.event_date
     and not exists (select 1 from public.team_event_links l where l.event_id = e.id)
   order by e.created_at desc limit 1;
  if v_event is null then
    insert into public.events(user_id, name, event_date, location)
    values (p_user, v_shared.name, v_shared.event_date, v_shared.location) returning id into v_event;
  end if;
  insert into public.team_event_links(event_id, team_event_id, user_id)
  values (v_event, p_team_event, p_user);
end $fn$;

-- ------------------------------------------------------------------ which leads count

create function public.sessions_team_capture() returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_member public.team_members;
  v_link public.team_event_links;
begin
  if tg_op = 'UPDATE' and new.event_id is not distinct from old.event_id then return null; end if;
  -- TEAMS_ENABLED off: nobody new counts, and nothing already counted changes.
  if not exists (select 1 from public.team_switch where is_on) then return null; end if;
  v_member := public.team_active(new.user_id);
  -- Not a member (any more): whatever the team already had, it keeps.
  if v_member.team_id is null then return null; end if;
  if tg_op = 'UPDATE' then
    -- Filed under another event: it leaves this team's report unless the new event is shared too.
    delete from public.team_leads l using public.team_events e
     where l.session_id = new.id and e.id = l.team_event_id and e.team_id = v_member.team_id;
  end if;
  select l.* into v_link from public.team_event_links l
    join public.team_events e on e.id = l.team_event_id and e.team_id = v_member.team_id
   where l.event_id = new.event_id and l.user_id = new.user_id;
  -- Someone met before the event was shared stays private, even when saved or moved later.
  if v_link.event_id is not null
     and new.registered_at >= public.team_counts_from(new, v_link.linked_at) then
    insert into public.team_leads(session_id, team_event_id, user_id)
    values (new.id, v_link.team_event_id, new.user_id) on conflict (session_id) do nothing;
  end if;
  return null;
end $fn$;

create trigger sessions_team_capture after insert or update of event_id on public.sessions
  for each row execute function public.sessions_team_capture();

-- Someone who left never writes to the team's people automatically again, whatever queues it: a new
-- plan, a retry, or a message handed back by the mailbox.
create function public.autopilot_sends_team_left() returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
begin
  if exists (
    select 1 from public.team_leads l join public.team_events e on e.id = l.team_event_id
     where l.session_id = new.session_id and l.user_id = new.user_id
       and not exists (select 1 from public.team_members m
                        where m.team_id = e.team_id and m.user_id = l.user_id and m.left_at is null)
  ) then
    new.state := 'stopped';
    new.reason := 'left_team';
    new.send_now_version := null;
  end if;
  return new;
end $fn$;

create trigger autopilot_sends_team_left before insert or update of state on public.autopilot_sends
  for each row when (new.state in ('planned', 'held', 'sending'))
  execute function public.autopilot_sends_team_left();

-- The last word before a message leaves. The same function as before under a new name, with one check
-- in front: for a team's lead, the sender must still be on that team. The share lock makes this wait
-- for a removal in progress, and a removal wait for this.
alter function public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text)
  rename to autopilot_claim_send_core;

create function public.autopilot_claim_send(
  p_send_id uuid, p_user_id uuid, p_version integer, p_details_revision integer, p_to_email text,
  p_connection_id uuid, p_from_email text, p_attempt_id uuid, p_dispatch boolean, p_send_snapshot text
) returns text
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session uuid;
  v_team uuid;
  v_result text;
begin
  select session_id into v_session from public.autopilot_sends where id = p_send_id and user_id = p_user_id;
  if v_session is null then return 'gone'; end if;
  perform public.lock_session_tree(v_session); -- advisory locks before any row lock
  select e.team_id into v_team from public.team_leads l join public.team_events e on e.id = l.team_event_id
   where l.session_id = v_session and l.user_id = p_user_id;
  if v_team is not null then
    perform 1 from public.team_members
     where team_id = v_team and user_id = p_user_id and left_at is null for share;
    if not found then
      perform public.autopilot_stop(v_session, 'left_team');
      return 'not_planned';
    end if;
  end if;
  v_result := public.autopilot_claim_send_core(p_send_id, p_user_id, p_version, p_details_revision,
    p_to_email, p_connection_id, p_from_email, p_attempt_id, p_dispatch, p_send_snapshot);
  -- Never report a claim on a row something stopped on the way.
  if v_result = 'claimed' and not exists (
    select 1 from public.autopilot_sends where id = p_send_id and state = 'sending')
  then return 'not_planned'; end if;
  return v_result;
end $fn$;

-- ------------------------------------------------------------------ switches and upkeep

-- TEAMS_ENABLED, passed on by the app (see team_switch).
create function public.team_master(p_on boolean)
returns void
language sql security definer
set search_path = public, pg_temp
as $fn$
  update public.team_switch set is_on = p_on where is_on is distinct from p_on;
$fn$;

-- Once a day with the retention purge: an invite is over 30 days after it was used, cancelled or ran out.
create function public.team_purge_invites()
returns integer
language sql security definer
set search_path = public, pg_temp
as $fn$
  with gone as (
    delete from public.team_invites
     where coalesce(accepted_at, revoked_at, expires_at) < now() - interval '30 days' returning 1)
  select count(*)::int from gone;
$fn$;

-- An erased account takes the invites waiting for its address with it. Only a confirmed address: anyone
-- can type someone else's.
create function public.users_team_invites() returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
begin
  if old.email_confirmed_at is not null then
    delete from public.team_invites where email = lower(btrim(old.email));
  end if;
  return old;
end $fn$;

create trigger users_team_invites after delete on auth.users
  for each row execute function public.users_team_invites();

-- ------------------------------------------------------------------ staff

-- The database cannot see STAFF_EMAILS: app/(ops)/ops/team/actions.ts checks staff first.
create function public.team_staff_create(p_name text, p_email text)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_user uuid;
  v_team uuid;
begin
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 120 then raise exception 'invalid_name'; end if;
  select id into v_user from auth.users
   where email = lower(btrim(p_email)) and email_confirmed_at is not null for key share;
  if v_user is null then raise exception 'user_not_found'; end if;
  insert into public.teams(name) values (btrim(p_name)) returning id into v_team;
  insert into public.team_members(team_id, user_id, role) values (v_team, v_user, 'manager');
  return v_team;
exception when unique_violation then
  raise exception 'already_in_team';
end $fn$;

create function public.team_staff_switch(p_team uuid, p_on boolean)
returns boolean
language sql security definer
set search_path = public, pg_temp
as $fn$
  with changed as (update public.teams set enabled = p_on where id = p_team returning 1)
  select exists (select 1 from changed);
$fn$;

-- Early access: being on a team that is switched on lets an address use the app, for as long as both
-- hold. A live invite counts only where the caller says so (creating the account).
create function public.team_email_allowed(p_email text, p_invited boolean)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from auth.users u
                   join public.team_members m on m.user_id = u.id and m.left_at is null
                   join public.teams t on t.id = m.team_id and t.enabled
                  where u.email = lower(btrim(p_email)) and u.email_confirmed_at is not null)
      or (p_invited and exists (
            select 1 from public.team_invites i join public.teams t on t.id = i.team_id and t.enabled
             where i.email = lower(btrim(p_email)) and i.accepted_at is null
               and i.revoked_at is null and i.expires_at > now()));
$fn$;

-- ------------------------------------------------------------------ members and invites

-- The caller's team: names and roles for everyone, open invites for a manager. Null: no team.
create function public.team_mine(p_user uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me public.team_members := public.team_active(p_user);
begin
  if v_me.team_id is null then return null; end if;
  return jsonb_build_object(
    'name', (select name from public.teams where id = v_me.team_id),
    'role', v_me.role,
    'members', (select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', p.full_name, 'role', m.role))
                  from public.team_members m left join public.profiles p on p.id = m.user_id
                 where m.team_id = v_me.team_id and m.left_at is null),
    'invites', case when v_me.role = 'manager' then coalesce(
      (select jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'role', i.role) order by i.email)
         from public.team_invites i
        where i.team_id = v_me.team_id and i.accepted_at is null and i.revoked_at is null
          and i.expires_at > now()), '[]'::jsonb) else '[]'::jsonb end);
end $fn$;

-- Inviting the same address again replaces the earlier link.
create function public.team_invite(p_actor uuid, p_email text, p_role text, p_hash text)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me public.team_members := public.team_active(p_actor);
  v_email text := lower(btrim(p_email));
  v_id uuid;
begin
  if v_me.role is distinct from 'manager' then raise exception 'team_forbidden' using errcode = '42501'; end if;
  perform 1 from public.teams where id = v_me.team_id for no key update;
  v_me := public.team_active(p_actor);
  if v_me.role is distinct from 'manager' then raise exception 'team_forbidden' using errcode = '42501'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_email'; end if;
  if exists (select 1 from public.team_members m join auth.users u on u.id = m.user_id
              where m.team_id = v_me.team_id and m.left_at is null and lower(u.email) = v_email)
  then raise exception 'already_member'; end if;
  -- Each one can send an email to a stranger, so a team has a daily limit.
  if (select count(*) from public.team_invites
       where team_id = v_me.team_id and created_at > now() - interval '24 hours') >= 50
  then raise exception 'invite_limit'; end if;

  update public.team_invites set revoked_at = now()
   where team_id = v_me.team_id and email = v_email and accepted_at is null and revoked_at is null;
  insert into public.team_invites(team_id, email, role, token_hash, invited_by)
  values (v_me.team_id, v_email, p_role, p_hash, p_actor) returning id into v_id;
  return v_id;
end $fn$;

create function public.team_invite_cancel(p_actor uuid, p_invite uuid)
returns boolean
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me public.team_members := public.team_active(p_actor);
begin
  if v_me.role is distinct from 'manager' then raise exception 'team_forbidden' using errcode = '42501'; end if;
  update public.team_invites set revoked_at = now()
   where id = p_invite and team_id = v_me.team_id and accepted_at is null and revoked_at is null;
  return found;
end $fn$;

-- What the join page may say. The team is named only to the address that was invited.
create function public.team_invite_preview(p_hash text, p_email text)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select coalesce((
    select case
      when i.accepted_at is not null or i.revoked_at is not null or not t.enabled then '{"status":"invalid"}'::jsonb
      when i.email is distinct from lower(btrim(p_email)) then '{"status":"wrong_email"}'::jsonb
      when i.expires_at <= now() then '{"status":"expired"}'::jsonb
      else jsonb_build_object('status', 'ok', 'team', t.name, 'role', i.role,
             'inviter', (select p.full_name from public.profiles p where p.id = i.invited_by)) end
      from public.team_invites i join public.teams t on t.id = i.team_id
     where i.token_hash = p_hash), '{"status":"invalid"}'::jsonb);
$fn$;

-- The address comes from the account, never from the caller.
create function public.team_join(p_user uuid, p_hash text)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_email text;
  v_team uuid;
  v_invite public.team_invites;
  v_shared uuid;
begin
  select lower(btrim(email)) into v_email from auth.users
   where id = p_user and email_confirmed_at is not null;
  select team_id into v_team from public.team_invites where token_hash = p_hash;
  perform 1 from public.teams where id = v_team and enabled for no key update;
  if not found then raise exception 'invite_invalid'; end if;
  select * into v_invite from public.team_invites where token_hash = p_hash for update;
  if v_invite.id is null or v_invite.accepted_at is not null or v_invite.revoked_at is not null
     or v_invite.expires_at <= now() or v_email is null or v_invite.email <> v_email
  then raise exception 'invite_invalid'; end if;
  if exists (select 1 from public.team_members where user_id = p_user and left_at is null)
  then raise exception 'already_in_team'; end if;
  if (select count(*) from public.team_members where team_id = v_team and left_at is null) >= 100
  then raise exception 'team_full'; end if;

  insert into public.team_members(team_id, user_id, role) values (v_team, p_user, v_invite.role)
  on conflict (team_id, user_id)
  do update set role = excluded.role, joined_at = now(), left_at = null;
  update public.team_invites set accepted_at = now(), accepted_by = p_user, email = null where id = v_invite.id;
  -- Events still to come, on now or just over (the same two days registration stays open).
  for v_shared in select id from public.team_events
                   where team_id = v_team and (event_date is null or event_date >= current_date - 2)
                   order by created_at
  loop
    perform public.team_link_event(p_user, v_shared);
  end loop;
  return v_team;
exception when unique_violation then
  raise exception 'already_in_team';
end $fn$;

-- A manager removes someone, or anyone leaves (p_user = p_actor).
create function public.team_remove(p_actor uuid, p_user uuid)
returns boolean
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me public.team_members := public.team_active(p_actor);
  v_them public.team_members;
  v_sessions uuid[];
  v_session uuid;
begin
  if v_me.team_id is null then raise exception 'team_forbidden' using errcode = '42501'; end if;
  perform 1 from public.teams where id = v_me.team_id for no key update;
  -- Again, now that nobody else can change the team.
  v_me := public.team_active(p_actor);
  if v_me.team_id is null or (p_actor <> p_user and v_me.role <> 'manager')
  then raise exception 'team_forbidden' using errcode = '42501'; end if;
  select * into v_them from public.team_members
   where team_id = v_me.team_id and user_id = p_user and left_at is null;
  if not found then return false; end if;
  if v_them.role = 'manager' and not exists (
    select 1 from public.team_members where team_id = v_me.team_id and user_id <> p_user
       and role = 'manager' and left_at is null)
  then raise exception 'last_manager'; end if;

  -- Their team leads with something waiting, locked before anything is written. A message planned after
  -- this list was read is stopped when it tries to leave (autopilot_claim_send).
  select array_agg(distinct l.session_id) into v_sessions from public.team_leads l
    join public.team_events e on e.id = l.team_event_id and e.team_id = v_me.team_id
    join public.autopilot_sends s on s.session_id = l.session_id
                                 and s.state in ('planned', 'held', 'failed', 'sending')
   where l.user_id = p_user;
  perform public.team_lock_leads(v_sessions);

  update public.team_members set left_at = now() where team_id = v_me.team_id and user_id = p_user;
  delete from public.team_event_links l using public.team_events e
   where l.user_id = p_user and e.id = l.team_event_id and e.team_id = v_me.team_id;
  -- Nothing they handed out may let them, or anyone they chose, back in.
  update public.team_invites set revoked_at = now()
   where team_id = v_me.team_id and invited_by = p_user and accepted_at is null and revoked_at is null;
  update public.team_report_links r set revoked_at = now()
    from public.team_events e
   where r.created_by = p_user and r.revoked_at is null and e.id = r.team_event_id and e.team_id = v_me.team_id;

  for v_session in select s from unnest(v_sessions) s order by s loop
    perform public.autopilot_stop(v_session, 'left_team');
  end loop;
  return true;
end $fn$;

-- ------------------------------------------------------------------ sharing an event

-- The rep shares their own event. p_earlier: also the people already saved in it, which is the only
-- way a lead from before counts. A manager's event reaches the whole team.
create function public.team_share_event(p_user uuid, p_event uuid, p_earlier boolean)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me public.team_members := public.team_active(p_user);
  v_event public.events;
  v_shared uuid;
  v_member uuid;
  v_sessions uuid[];
begin
  if v_me.team_id is null then raise exception 'team_forbidden' using errcode = '42501'; end if;
  perform 1 from public.teams where id = v_me.team_id for no key update;
  v_me := public.team_active(p_user);
  if v_me.team_id is null then raise exception 'team_forbidden' using errcode = '42501'; end if;
  select * into v_event from public.events where id = p_event and user_id = p_user and name <> 'Unsorted';
  if not found then raise exception 'event_not_found'; end if;
  if p_earlier then
    select array_agg(id) into v_sessions from public.sessions where event_id = p_event and user_id = p_user;
    perform public.team_lock_leads(v_sessions);
  end if;

  select team_event_id into v_shared from public.team_event_links where event_id = p_event;
  if v_shared is null then
    select e.id into v_shared from public.team_events e
     where e.team_id = v_me.team_id and lower(btrim(e.name)) = lower(btrim(v_event.name))
       and e.event_date is not distinct from v_event.event_date
     order by e.created_at limit 1;
    if v_shared is null then
      insert into public.team_events(team_id, name, event_date, location, currency)
      values (v_me.team_id, v_event.name, v_event.event_date, v_event.location,
              coalesce((select currency from public.team_events where team_id = v_me.team_id
                         order by (stand_cost is not null) desc, created_at desc limit 1), 'GBP'))
      returning id into v_shared;
    end if;
    insert into public.team_event_links(event_id, team_event_id, user_id) values (p_event, v_shared, p_user);
  end if;

  if p_earlier then
    insert into public.team_leads(session_id, team_event_id, user_id)
    select s.id, v_shared, p_user from public.sessions s
     where s.id = any(v_sessions) and s.event_id = p_event and s.user_id = p_user and public.team_live_lead(s)
    on conflict (session_id) do nothing;
  end if;

  if v_me.role = 'manager' and (v_event.event_date is null or v_event.event_date >= current_date - 2) then
    for v_member in select user_id from public.team_members
                     where team_id = v_me.team_id and left_at is null and user_id <> p_user order by user_id
    loop
      perform public.team_link_event(v_member, v_shared);
    end loop;
  end if;
  return v_shared;
end $fn$;

-- For the rep's own event page. Null: not on a team, or not their event.
create function public.team_event_state(p_user uuid, p_event uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'team', t.name, 'role', m.role, 'teamEventId', l.team_event_id,
    'private', (select count(*) from public.sessions s
                 where s.event_id = e.id and s.user_id = p_user and public.team_live_lead(s)
                   and not exists (select 1 from public.team_leads x where x.session_id = s.id)))
    from public.team_active(p_user) m
    join public.teams t on t.id = m.team_id
    join public.events e on e.id = p_event and e.user_id = p_user and e.name <> 'Unsorted'
    left join public.team_event_links l on l.event_id = e.id;
$fn$;

-- The manager's event switcher.
create function public.team_events_for(p_actor uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'date', e.event_date)
                            order by e.event_date desc nulls last, e.created_at desc), '[]'::jsonb)
    from public.team_active(p_actor) m
    join public.team_events e on e.team_id = m.team_id
   where m.role = 'manager';
$fn$;

-- ------------------------------------------------------------------ the report

-- One element per lead that counts. `known` is the same "is there anything to go on" test as
-- lib/rep/recovery.ts needsContact. `topics` are the rep's SAVED topics only; `event_topics` is the
-- event's own list and `other` only says there was something else.
create function public.team_report_rows(p_team_event uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', l.user_id,
    'reach', public.team_reachable(s.prospect_email, s.prospect_phone, s.linkedin_url,
                                   s.prospect_submitted_email, s.prospect_submitted_phone),
    'sent', s.followup_sent_at is not null,
    'closed', coalesce(s.followup_outcome = 'dropped', false),
    'booked', exists (select 1 from public.bookings b
                       where b.session_id = s.id and b.status in ('confirmed', 'rescheduled')),
    'topics', topic.saved,
    'event_topics', topic.listed,
    'other', topic.other or nullif(btrim(s.custom_problems), '') is not null,
    'known', coalesce(nullif(btrim(s.prospect_name), ''), nullif(btrim(s.prospect_company), ''),
                      nullif(btrim(s.memorable_info), ''), nullif(btrim(s.custom_problems), '')) is not null
             or exists (select 1 from unnest(s.problems) p where btrim(p) <> '')
             or exists (select 1 from public.card_leads c where c.session_id = s.id
                         and coalesce(nullif(btrim(c.name), ''), nullif(btrim(c.company), '')) is not null)
             or exists (select 1 from jsonb_array_elements(
                          case jsonb_typeof(s.prospect_form_answers) when 'array'
                               then s.prospect_form_answers else '[]'::jsonb end) a
                         where lower(btrim(a->>'label')) in ('name', 'full name', 'your name', 'company', 'company name')
                           and btrim(a->>'value') <> ''),
    'waiting', exists (select 1 from public.autopilot_sends x
                         join public.autopilot_settings a on a.user_id = x.user_id and a.enabled and a.paused_at is null
                        where x.session_id = s.id and x.state = 'held' and x.reason = 'needs_approval')
  )), '[]'::jsonb)
    from public.team_leads l
    join public.sessions s on s.id = l.session_id and public.team_live_lead(s)
    join public.events e on e.id = s.event_id
    cross join lateral (
      select coalesce(jsonb_agg(btrim(saved.problem)) filter (where saved.problem is not null), '[]'::jsonb) as saved,
             coalesce(jsonb_agg(listed.problem) filter (where saved.problem is null and listed.problem is not null), '[]'::jsonb) as listed,
             coalesce(bool_or(saved.problem is null and listed.problem is null), false) as other
        from (select distinct lower(btrim(p)) as key from unnest(s.problems) p where btrim(p) <> '') picked
        left join lateral (select k.problem from public.playbook_entries k
                            where k.user_id = s.user_id and lower(btrim(k.problem)) = picked.key
                            order by k.created_at limit 1) saved on true
        left join lateral (select btrim(n #>> '{}') as problem
                             from jsonb_path_query(e.niches, '$[*].problems[*]') n
                            where lower(btrim(n #>> '{}')) = picked.key limit 1) listed on true
    ) topic
   where l.team_event_id = p_team_event;
$fn$;

create function public.team_report(p_actor uuid, p_team_event uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $fn$
declare
  v_team uuid := public.team_manager_of(p_actor, p_team_event);
begin
  return (select jsonb_build_object(
    'name', e.name, 'date', e.event_date, 'stand_cost', e.stand_cost, 'currency', e.currency,
    'links', (select count(*) from public.team_report_links r
               where r.team_event_id = e.id and r.revoked_at is null and r.expires_at > now()),
    -- Everyone on the team now, and anyone who left but whose leads the team kept.
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
                    'id', m.user_id, 'name', p.full_name, 'left', m.left_at is not null,
                    'mailbox_off', m.left_at is null and exists (
                      select 1 from public.autopilot_settings a
                       where a.user_id = m.user_id and a.enabled and a.paused_at is null
                         and not exists (select 1 from public.mailbox_connections c
                                          where c.user_id = m.user_id and c.status = 'connected')))), '[]'::jsonb)
                  from public.team_members m left join public.profiles p on p.id = m.user_id
                 where m.team_id = v_team
                   and (m.left_at is null or exists (select 1 from public.team_leads l
                         where l.team_event_id = e.id and l.user_id = m.user_id))),
    'leads', public.team_report_rows(e.id))
    from public.team_events e where e.id = p_team_event);
end $fn$;

create function public.team_stand_cost(p_actor uuid, p_team_event uuid, p_cost numeric, p_currency text)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.team_manager_of(p_actor, p_team_event);
  update public.team_events set stand_cost = p_cost, currency = p_currency where id = p_team_event;
end $fn$;

-- Several links can be live, so sending a second one never breaks the first.
create function public.team_report_share(p_actor uuid, p_team_event uuid, p_hash text, p_topics text[])
returns timestamptz
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_expires timestamptz;
begin
  -- The same lock as team_remove, then the check again: a manager being removed leaves no link behind.
  perform 1 from public.teams where id = public.team_manager_of(p_actor, p_team_event) for no key update;
  perform public.team_manager_of(p_actor, p_team_event);
  delete from public.team_report_links
   where team_event_id = p_team_event and (expires_at <= now() or revoked_at < now() - interval '30 days');
  if (select count(*) from public.team_report_links
       where team_event_id = p_team_event and created_at > now() - interval '24 hours') >= 50
  then raise exception 'link_limit'; end if;
  insert into public.team_report_links(team_event_id, token_hash, created_by, topics)
  values (p_team_event, p_hash, p_actor, coalesce(p_topics, '{}')) returning expires_at into v_expires;
  return v_expires;
end $fn$;

create function public.team_report_unshare(p_actor uuid, p_team_event uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.team_manager_of(p_actor, p_team_event);
  update public.team_report_links set revoked_at = now()
   where team_event_id = p_team_event and revoked_at is null;
end $fn$;

-- The page behind a shared link: totals, the cost of one meeting (never the total spent) and the topics
-- the manager approved, counted from reps' saved topics. No rep, lead or team. Null: unknown, off or expired.
create function public.team_report_open(p_hash text)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'name', e.name, 'currency', e.currency, 'met', n.met, 'reach', n.reach, 'sent', n.sent, 'booked', n.booked,
    'cost_per_meeting', e.stand_cost / nullif(n.booked, 0),
    'topics', (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.count)), '[]'::jsonb)
                 from (select picked.name, (select count(*) from jsonb_array_elements(rows.leads) lead
                                             where exists (select 1 from jsonb_array_elements_text(lead->'topics') had
                                                            where lower(had) = lower(picked.name))) as count
                         from unnest(r.topics) picked(name)) x where x.count > 0))
    from public.team_report_links r
    join public.team_events e on e.id = r.team_event_id
    join public.teams t on t.id = e.team_id and t.enabled
    cross join lateral (select public.team_report_rows(e.id) as leads) rows
    cross join lateral (
      select count(*) as met, count(*) filter (where (lead->>'reach')::boolean) as reach,
             count(*) filter (where (lead->>'sent')::boolean) as sent,
             count(*) filter (where (lead->>'booked')::boolean) as booked
        from jsonb_array_elements(rows.leads) lead) n
   where r.token_hash = p_hash and r.revoked_at is null and r.expires_at > now();
$fn$;

-- ------------------------------------------------------------------ grants

revoke execute on function
  public.team_active(uuid), public.team_manager_of(uuid, uuid), public.team_live_lead(public.sessions),
  public.team_link_event(uuid, uuid), public.sessions_team_capture(), public.autopilot_sends_team_left(),
  public.team_staff_create(text, text), public.team_staff_switch(uuid, boolean),
  public.team_email_allowed(text, boolean), public.team_mine(uuid),
  public.team_invite(uuid, text, text, text), public.team_invite_cancel(uuid, uuid),
  public.team_invite_preview(text, text), public.team_join(uuid, text), public.team_remove(uuid, uuid),
  public.team_share_event(uuid, uuid, boolean), public.team_event_state(uuid, uuid),
  public.team_events_for(uuid), public.team_report_rows(uuid), public.team_report(uuid, uuid),
  public.team_stand_cost(uuid, uuid, numeric, text), public.team_report_share(uuid, uuid, text, text[]),
  public.team_report_unshare(uuid, uuid), public.team_report_open(text)
  from public, anon, authenticated;
revoke execute on function
  public.team_reachable(text, text, text, text, text), public.team_counts_from(public.sessions, timestamptz),
  public.team_lock_leads(uuid[]), public.users_team_invites(), public.team_purge_invites(),
  public.team_master(boolean), public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text)
  from public, anon, authenticated;
-- The internal pieces answer without checking who asks, so not even the server calls them directly.
revoke execute on function public.team_link_event(uuid, uuid), public.team_report_rows(uuid),
  public.team_active(uuid), public.team_manager_of(uuid, uuid), public.team_lock_leads(uuid[]),
  public.autopilot_claim_send_core(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text) from service_role;
grant execute on function
  public.team_reachable(text, text, text, text, text), public.team_counts_from(public.sessions, timestamptz),
  public.team_purge_invites(), public.team_master(boolean),
  public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text),
  public.team_live_lead(public.sessions),
  public.team_staff_create(text, text), public.team_staff_switch(uuid, boolean),
  public.team_email_allowed(text, boolean), public.team_mine(uuid),
  public.team_invite(uuid, text, text, text), public.team_invite_cancel(uuid, uuid),
  public.team_invite_preview(text, text), public.team_join(uuid, text), public.team_remove(uuid, uuid),
  public.team_share_event(uuid, uuid, boolean), public.team_event_state(uuid, uuid),
  public.team_events_for(uuid), public.team_report(uuid, uuid),
  public.team_stand_cost(uuid, uuid, numeric, text), public.team_report_share(uuid, uuid, text, text[]),
  public.team_report_unshare(uuid, uuid), public.team_report_open(text)
  to service_role;
