-- BEGIN ROLLBACK
-- drop trigger if exists bookings_cancel_followup_reminders on public.bookings;
-- drop trigger if exists sessions_cancel_followup_reminders on public.sessions;
-- drop function if exists public.followup_cancel_reminders_on_booking();
-- drop function if exists public.followup_cancel_reminders_on_close();
-- drop function if exists public.followup_cancel_reminder(uuid, uuid);
-- drop function if exists public.followup_set_reminder(uuid, uuid, uuid, timestamptz, text);
-- drop function if exists public.followup_record(uuid, uuid, text, uuid, uuid);
-- drop function if exists public.followup_handoff_open(uuid, uuid);
-- drop function if exists public.followup_lead_closed(uuid);
-- drop function if exists public.followup_save_version(uuid, uuid, text, text, text, text, text);
-- drop function if exists public.followup_end_reminders(uuid, text, text);
-- drop function if exists public.followup_own_session(uuid, uuid);
-- drop table if exists public.followup_reminders;
-- drop table if exists public.followup_events;
-- drop table if exists public.followup_draft_versions;
-- delete from public.followup_drafts d using public.followup_drafts k
--  where d.session_id = k.session_id and d.generated_at > k.generated_at;
-- drop index if exists public.followup_drafts_one_per_channel;
-- create unique index followup_drafts_one_per_session on public.followup_drafts(session_id);
-- alter table public.followup_drafts drop constraint followup_drafts_channel_check;
-- update public.followup_drafts set channel = 'none' where channel in ('whatsapp', 'sms');
-- alter table public.followup_drafts add constraint followup_drafts_channel_check
--   check (channel in ('linkedin', 'email', 'none'));
-- create or replace function public.save_followup_draft(
--   p_session_id uuid,
--   p_channel    text,
--   p_text       text
-- ) returns boolean
-- language plpgsql
-- security definer
-- set search_path = public, pg_temp
-- as $fn$
-- declare
--   v_inserted int;
-- begin
--   perform public.lock_session_tree(p_session_id);
--   perform 1 from public.sessions
--    where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
--   if not found then return false; end if;
--
--   insert into public.followup_drafts(session_id, channel, draft_text)
--   values (p_session_id, p_channel, p_text)
--   on conflict (session_id) do nothing;
--
--   get diagnostics v_inserted = row_count;
--   if v_inserted = 1 then
--     insert into public.session_events(session_id, type, meta)
--     values (p_session_id, 'followup_drafted', jsonb_build_object('channel', p_channel));
--   end if;
--   return v_inserted = 1;
-- end $fn$;
-- END ROLLBACK

-- T-119, v0.4 slice 1: the follow-up composer.
--
--   followup_drafts           one row per lead + channel (was one per lead, LinkedIn/email only).
--   followup_draft_versions   every text the rep could send: the app's draft (origin 'ai'), a
--                             refined one, or the rep's own words (origin 'own').
--   followup_events           what the rep told us: handed_off (the app opened another app),
--                             not_sent / marked_sent (the answer to "Did you send it?"),
--                             marked_replied, marked_booked. Bound to a version and channel.
--   followup_reminders        "Remind me": one pending reminder per lead, pinned to a version
--                             and channel, shown in Today when due (in-app only).
--
-- Reminders stop by themselves only on facts the database knows: a recorded reply, a booking,
-- an opt-out ('dropped'), a removal request, a voided session or deletion (cascade). Replies sent
-- to the rep's own inbox are invisible to us, hence Mark replied.
--
-- Writes go only through the security-definer functions below, callable by service_role only.
-- The signed-in role can at most read its own rows (RLS through the session's owner).

set local lock_timeout = '5s';

-- ------------------------------------------------------------------ drafts per channel

alter table public.followup_drafts drop constraint followup_drafts_channel_check;
alter table public.followup_drafts
  add constraint followup_drafts_channel_check
  check (channel in ('linkedin', 'email', 'whatsapp', 'sms', 'none'));
drop index public.followup_drafts_one_per_session;
create unique index followup_drafts_one_per_channel
  on public.followup_drafts(session_id, channel);

-- ------------------------------------------------------------------ versions

create table public.followup_draft_versions (
  id          uuid primary key default gen_random_uuid(),
  draft_id    uuid not null references public.followup_drafts(id) on delete cascade,
  session_id  uuid not null references public.sessions(id) on delete cascade,
  channel     text not null check (channel in ('linkedin', 'email', 'whatsapp', 'sms', 'none')),
  origin      text not null check (origin in ('ai', 'own')),
  body        text not null check (char_length(btrim(body)) between 1 and 4000),
  subject     text check (subject is null or char_length(subject) <= 60),
  -- passed: an AI text that passed the checks. unchecked: the rep's own words, or a backfilled
  -- template draft. A failed revision is never stored.
  gate_status text not null check (gate_status in ('passed', 'unchecked')),
  created_at  timestamptz not null default now(),
  -- The database backstop for the LinkedIn invitation limit.
  constraint followup_versions_linkedin_limit
    check (channel <> 'linkedin' or char_length(body) <= 200),
  constraint followup_versions_own_unchecked
    check (origin <> 'own' or gate_status = 'unchecked')
);
create index followup_draft_versions_draft on public.followup_draft_versions(draft_id, created_at desc);
create index followup_draft_versions_session on public.followup_draft_versions(session_id);

-- ------------------------------------------------------------------ outcome events

create table public.followup_events (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references public.sessions(id) on delete cascade,
  kind             text not null check (kind in
                     ('handed_off', 'not_sent', 'marked_sent', 'marked_replied', 'marked_booked')),
  draft_version_id uuid references public.followup_draft_versions(id) on delete cascade,
  channel          text check (channel in ('linkedin', 'email', 'whatsapp', 'sms', 'none')),
  -- Rows written by this migration from the old single sent/replied markers.
  backfilled       boolean not null default false,
  -- The hand-off a not_sent / marked_sent answers: one answer per hand-off, so a double tap or a
  -- retry can never record the same send twice.
  handoff_id       uuid references public.followup_events(id) on delete cascade,
  created_at       timestamptz not null default now(),
  constraint followup_events_answers_handoff check (
    backfilled or kind not in ('not_sent', 'marked_sent') or handoff_id is not null
  ),
  constraint followup_events_bound check (
    backfilled
    or kind in ('marked_replied', 'marked_booked')
    or (draft_version_id is not null and channel is not null)
  )
);
create index followup_events_session on public.followup_events(session_id, created_at desc);
create index followup_events_version on public.followup_events(draft_version_id);
-- Unique allows many NULLs (every other event); it also indexes the foreign key.
create unique index followup_events_one_answer on public.followup_events(handoff_id);

-- ------------------------------------------------------------------ reminders

create table public.followup_reminders (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references public.sessions(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  draft_version_id uuid not null references public.followup_draft_versions(id) on delete cascade,
  channel          text not null check (channel in ('linkedin', 'email', 'whatsapp', 'sms', 'none')),
  due_at           timestamptz not null,
  timezone         text not null check (char_length(timezone) between 1 and 64),
  status           text not null default 'pending'
                     check (status in ('pending', 'done', 'cancelled')),
  ended_reason     text check (ended_reason in
                     ('sent', 'replied', 'booked', 'opted_out', 'removed', 'replaced', 'rep')),
  created_at       timestamptz not null default now(),
  ended_at         timestamptz,
  constraint followup_reminders_end check ((status = 'pending') = (ended_at is null))
);
-- One live reminder per lead.
create unique index followup_reminders_one_pending
  on public.followup_reminders(session_id) where status = 'pending';
create index followup_reminders_session on public.followup_reminders(session_id);
-- Today reads "my due reminders" (also covers the user_id foreign key).
create index followup_reminders_due on public.followup_reminders(user_id, status, due_at);
create index followup_reminders_version on public.followup_reminders(draft_version_id);

-- ------------------------------------------------------------------ access

alter table public.followup_draft_versions enable row level security;
alter table public.followup_events         enable row level security;
alter table public.followup_reminders      enable row level security;

create policy followup_draft_versions_owner on public.followup_draft_versions
  for select to authenticated
  using (exists (select 1 from public.sessions s
                  where s.id = followup_draft_versions.session_id
                    and s.user_id = (select auth.uid())));
create policy followup_events_owner on public.followup_events
  for select to authenticated
  using (exists (select 1 from public.sessions s
                  where s.id = followup_events.session_id
                    and s.user_id = (select auth.uid())));
create policy followup_reminders_owner on public.followup_reminders
  for select to authenticated
  using (exists (select 1 from public.sessions s
                  where s.id = followup_reminders.session_id
                    and s.user_id = (select auth.uid())));

-- Like every table since T-017 (20261204090000): the API roles get nothing; the policies above
-- are the backstop should a grant ever come back.
revoke all on public.followup_draft_versions, public.followup_events, public.followup_reminders
  from public, anon, authenticated;
grant all on public.followup_draft_versions, public.followup_events, public.followup_reminders
  to service_role;

-- ------------------------------------------------------------------ backfill

insert into public.followup_draft_versions
  (draft_id, session_id, channel, origin, body, gate_status, created_at)
select d.id, d.session_id, d.channel, 'ai',
       case when d.channel = 'linkedin' then left(d.draft_text, 200) else left(d.draft_text, 4000) end,
       'unchecked', d.generated_at
  from public.followup_drafts d
 where char_length(btrim(d.draft_text)) > 0;

insert into public.followup_events (session_id, kind, draft_version_id, channel, backfilled, created_at)
select s.id, 'marked_sent', v.id, v.channel, true, s.followup_sent_at
  from public.sessions s
  left join lateral (
    select v.id, v.channel from public.followup_draft_versions v
     where v.session_id = s.id order by v.created_at desc limit 1
  ) v on true
 where s.followup_sent_at is not null;

insert into public.followup_events (session_id, kind, backfilled, created_at)
select s.id, 'marked_replied', true, coalesce(s.followup_sent_at, s.updated_at)
  from public.sessions s
 where s.followup_outcome = 'replied';

-- ------------------------------------------------------------------ helpers

-- The rep's own live lead, locked; null when it is not theirs, not active or pending removal.
create function public.followup_own_session(p_session_id uuid, p_user_id uuid)
returns public.sessions
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id);
  select * into v_session from public.sessions
   where id = p_session_id and user_id = p_user_id
     and status = 'active' and erasure_requested_at is null
   for update;
  if not found then return null; end if;
  return v_session;
end $fn$;
revoke execute on function public.followup_own_session(uuid, uuid) from public, anon, authenticated;

create function public.followup_end_reminders(p_session_id uuid, p_status text, p_reason text)
returns void
language sql
set search_path = public, pg_temp
as $fn$
  update public.followup_reminders
     set status = p_status, ended_reason = p_reason, ended_at = now()
   where session_id = p_session_id and status = 'pending';
$fn$;
revoke execute on function public.followup_end_reminders(uuid, text, text)
  from public, anon, authenticated;

-- True when a follow-up could never be useful: the lead replied, opted out ('dropped') or booked.
create function public.followup_lead_closed(p_session_id uuid)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.sessions
                  where id = p_session_id and followup_outcome in ('replied', 'dropped'))
      or exists (select 1 from public.bookings
                  where session_id = p_session_id and status in ('confirmed', 'rescheduled'));
$fn$;
revoke execute on function public.followup_lead_closed(uuid) from public, anon, authenticated;

-- The server-side recheck right before a hand-off: 'open', 'closed', or null when the lead is
-- not the rep's, not active or pending removal.
create function public.followup_handoff_open(p_session_id uuid, p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.lock_session_tree(p_session_id);
  if public.followup_own_session(p_session_id, p_user_id) is null then return null; end if;
  return case when public.followup_lead_closed(p_session_id) then 'closed' else 'open' end;
end $fn$;

-- ------------------------------------------------------------------ save a version

create function public.followup_save_version(
  p_session_id  uuid,
  p_user_id     uuid,
  p_channel     text,
  p_origin      text,
  p_body        text,
  p_subject     text,
  p_gate_status text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_draft uuid;
  v_version uuid;
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return null; end if;

  insert into public.followup_drafts (session_id, channel, draft_text)
  values (p_session_id, p_channel, p_body)
  on conflict (session_id, channel) do update set draft_text = excluded.draft_text
  returning id into v_draft;

  insert into public.followup_draft_versions
    (draft_id, session_id, channel, origin, body, subject, gate_status)
  values (v_draft, p_session_id, p_channel, p_origin, p_body,
          case when p_channel = 'email' then nullif(btrim(p_subject), '') end, p_gate_status)
  returning id into v_version;
  return v_version;
end $fn$;

-- ------------------------------------------------------------------ record an outcome

-- handed_off needs a version of THIS lead (its channel is recorded) and raises 'followup_closed'
-- when the lead replied, opted out or booked. not_sent / marked_sent answer ONE hand-off
-- (p_handoff_id): the version and channel come from it, a second answer returns the first one's
-- id and records nothing, and marked_sent ends only the reminder pinned to that version.
-- marked_replied closes the follow-up as replied; marked_booked books it by hand (or keeps the
-- booking there is). Both end the live reminder. Returns the event id, or null when the lead is
-- not the rep's (or the version / hand-off is not this lead's).
create function public.followup_record(
  p_session_id uuid,
  p_user_id    uuid,
  p_kind       text,
  p_version_id uuid,
  p_handoff_id uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_channel text;
  v_version uuid := p_version_id;
  v_event uuid;
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return null; end if;

  if p_kind = 'handed_off' then
    select channel into v_channel from public.followup_draft_versions
     where id = p_version_id and session_id = p_session_id;
    if not found then return null; end if;
    if public.followup_lead_closed(p_session_id) then
      raise exception 'followup_closed' using errcode = 'P0001';
    end if;
  elsif p_kind in ('not_sent', 'marked_sent') then
    select draft_version_id, channel into v_version, v_channel from public.followup_events
     where id = p_handoff_id and session_id = p_session_id and kind = 'handed_off';
    if not found then return null; end if;
    select id into v_event from public.followup_events where handoff_id = p_handoff_id;
    if found then return v_event; end if;
  elsif p_kind not in ('marked_replied', 'marked_booked') then
    raise exception 'invalid_kind' using errcode = '22023';
  end if;

  if p_kind = 'marked_sent' then
    if v_session.followup_sent_at is null then
      update public.sessions set followup_sent_at = now() where id = p_session_id;
      insert into public.session_events(session_id, type, meta)
      values (p_session_id, 'followup_sent', jsonb_build_object('channel', v_channel));
    end if;
    update public.followup_drafts d set sent_at = coalesce(d.sent_at, now())
      from public.followup_draft_versions v
     where v.id = v_version and d.id = v.draft_id;
    -- Only the reminder that pinned this version was to send it; any other stays.
    update public.followup_reminders
       set status = 'done', ended_reason = 'sent', ended_at = now()
     where session_id = p_session_id and status = 'pending' and draft_version_id = v_version;
  elsif p_kind = 'marked_replied' then
    update public.sessions set followup_outcome = 'replied'
     where id = p_session_id and (followup_outcome is null or followup_outcome = 'met_in_person');
    perform public.followup_end_reminders(p_session_id, 'cancelled', 'replied');
  elsif p_kind = 'marked_booked' then
    if not exists (select 1 from public.bookings
                    where session_id = p_session_id and status in ('confirmed', 'rescheduled')) then
      perform public.mark_session_booked(p_session_id, p_user_id);
    end if;
    perform public.followup_end_reminders(p_session_id, 'cancelled', 'booked');
  end if;

  insert into public.followup_events (session_id, kind, draft_version_id, channel, handoff_id)
  values (p_session_id, p_kind,
          case when v_channel is null then null else v_version end, v_channel,
          case when p_kind in ('not_sent', 'marked_sent') then p_handoff_id end)
  returning id into v_event;
  return v_event;
end $fn$;

-- ------------------------------------------------------------------ reminders

-- Sets (or replaces) the lead's one reminder, pinned to a version of this lead and its channel.
-- Raises 'followup_closed' when it could never be useful: replied, opted out or booked.
create function public.followup_set_reminder(
  p_session_id uuid,
  p_user_id    uuid,
  p_version_id uuid,
  p_due_at     timestamptz,
  p_timezone   text
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_channel text;
  v_id uuid;
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return null; end if;
  select channel into v_channel from public.followup_draft_versions
   where id = p_version_id and session_id = p_session_id;
  if not found then return null; end if;

  if public.followup_lead_closed(p_session_id) then
    raise exception 'followup_closed' using errcode = 'P0001';
  end if;

  perform public.followup_end_reminders(p_session_id, 'cancelled', 'replaced');
  insert into public.followup_reminders
    (session_id, user_id, draft_version_id, channel, due_at, timezone)
  values (p_session_id, p_user_id, p_version_id, v_channel, p_due_at, p_timezone)
  returning id into v_id;
  return v_id;
end $fn$;

create function public.followup_cancel_reminder(p_session_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return false; end if;
  perform public.followup_end_reminders(p_session_id, 'cancelled', 'rep');
  return true;
end $fn$;

-- A reply recorded elsewhere, an opt-out, a removal request or a voided lead ends the reminder.
create function public.followup_cancel_reminders_on_close()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if new.erasure_requested_at is not null or new.status <> 'active' then
    perform public.followup_end_reminders(new.id, 'cancelled', 'removed');
  elsif new.followup_outcome = 'dropped' then
    perform public.followup_end_reminders(new.id, 'cancelled', 'opted_out');
  elsif new.followup_outcome = 'replied' then
    perform public.followup_end_reminders(new.id, 'cancelled', 'replied');
  end if;
  return null;
end $fn$;

create trigger sessions_cancel_followup_reminders
  after update of erasure_requested_at, status, followup_outcome on public.sessions
  for each row
  when (new.erasure_requested_at is not null or new.status <> 'active'
        or new.followup_outcome in ('replied', 'dropped'))
  execute function public.followup_cancel_reminders_on_close();

-- Any booking (Cal.com webhook or by hand) ends it too.
create function public.followup_cancel_reminders_on_booking()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.followup_end_reminders(new.session_id, 'cancelled', 'booked');
  return null;
end $fn$;

create trigger bookings_cancel_followup_reminders
  after insert or update of status on public.bookings
  for each row
  when (new.status in ('confirmed', 'rescheduled'))
  execute function public.followup_cancel_reminders_on_booking();

revoke execute on function
  public.followup_save_version(uuid, uuid, text, text, text, text, text),
  public.followup_record(uuid, uuid, text, uuid, uuid),
  public.followup_handoff_open(uuid, uuid),
  public.followup_set_reminder(uuid, uuid, uuid, timestamptz, text),
  public.followup_cancel_reminder(uuid, uuid),
  public.followup_cancel_reminders_on_close(),
  public.followup_cancel_reminders_on_booking()
  from public, anon, authenticated;
grant execute on function
  public.followup_save_version(uuid, uuid, text, text, text, text, text),
  public.followup_record(uuid, uuid, text, uuid, uuid),
  public.followup_handoff_open(uuid, uuid),
  public.followup_set_reminder(uuid, uuid, uuid, timestamptz, text),
  public.followup_cancel_reminder(uuid, uuid)
  to service_role;

-- ------------------------------------------------------------------ the no-tap job

-- Still one no-tap draft per lead (the queue checks for any draft); now keyed by channel too,
-- and its text is the lead's first version.
create or replace function public.save_followup_draft(
  p_session_id uuid,
  p_channel    text,
  p_text       text
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_draft uuid;
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions
   where id = p_session_id and status = 'active' and erasure_requested_at is null for share;
  if not found then return false; end if;
  if exists (select 1 from public.followup_drafts where session_id = p_session_id) then
    return false;
  end if;

  insert into public.followup_drafts(session_id, channel, draft_text)
  values (p_session_id, p_channel, p_text)
  on conflict (session_id, channel) do nothing
  returning id into v_draft;
  if v_draft is null then return false; end if;

  if p_channel <> 'linkedin' or char_length(p_text) <= 200 then
    insert into public.followup_draft_versions
      (draft_id, session_id, channel, origin, body, gate_status)
    values (v_draft, p_session_id, p_channel, 'ai', p_text, 'unchecked');
  end if;
  insert into public.session_events(session_id, type, meta)
  values (p_session_id, 'followup_drafted', jsonb_build_object('channel', p_channel));
  return true;
end $fn$;
