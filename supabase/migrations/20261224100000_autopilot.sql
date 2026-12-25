-- BEGIN ROLLBACK
-- drop trigger if exists prospect_requests_autopilot on public.prospect_requests;
-- drop trigger if exists bookings_autopilot on public.bookings;
-- drop trigger if exists sessions_autopilot on public.sessions;
-- drop function if exists public.autopilot_on_request(), public.autopilot_on_booking(),
--   public.autopilot_on_session_change();
-- drop function if exists public.autopilot_opt_out(uuid, text, boolean);
-- drop function if exists public.autopilot_record_signal(uuid, uuid, text, text, integer);
-- drop function if exists public.autopilot_correct_address(uuid, uuid, text, integer, text, text);
-- drop function if exists public.autopilot_set_due(uuid, timestamptz);
-- drop function if exists public.autopilot_save_settings(uuid, boolean, integer, boolean);
-- drop function if exists public.autopilot_replan(uuid, text[]);
-- drop function if exists public.autopilot_batch_review(uuid, uuid, integer, text, boolean);
-- drop function if exists public.autopilot_rep_action(uuid, uuid, text, text, integer, text, text, text);
-- drop function if exists public.autopilot_recover_stale();
-- drop function if exists public.autopilot_finish(uuid, uuid, uuid, text, text);
-- drop function if exists public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text);
-- drop function if exists public.autopilot_save_plan(uuid, uuid, text, integer, integer, text, text,
--   timestamptz, text, text, text, text, boolean, boolean);
-- drop function if exists public.autopilot_plan_facts(uuid, uuid, text);
-- drop function if exists public.autopilot_facts(uuid, uuid, text);
-- drop function if exists public.autopilot_rep_email(public.sessions);
-- drop function if exists public.autopilot_stop(uuid, text, uuid), public.autopilot_note(uuid, text);
-- drop function if exists public.autopilot_queue_plan(uuid, uuid, text, timestamptz);
-- drop function if exists public.autopilot_lock_address(text);
-- drop trigger if exists mailbox_sender_check on public.mailbox_connections;
-- drop function if exists public.autopilot_queue_sender_check();
-- drop table if exists public.autopilot_dispatches, public.autopilot_events, public.autopilot_sends, public.do_not_contact,
--   public.mailbox_connections, public.autopilot_settings;
-- drop function if exists public.autopilot_address_hash(uuid, text);
-- alter table public.sessions drop column if exists autopilot_ignored_submission_hash;
-- delete from public.jobs where type in ('autopilot_plan', 'autopilot_send', 'autopilot_sender_check');
-- END ROLLBACK

-- Autopilot: the rep's own mailbox sends one personal follow-up and at most one nudge.
-- Off (AUTOPILOT_ENABLED unset) nothing here is read or written: the triggers do nothing for a rep
-- with no autopilot_settings row, and only the switched-on app can create one.
--
--   autopilot_settings   per rep: on, send time (minutes after midnight, rep time), how many sends
--                        they have approved, paused.
--   mailbox_connections  the rep's one connected mailbox. Tokens are stored only encrypted.
--   autopilot_sends      one row per lead and kind ('first', 'nudge'): never a third message.
--   do_not_contact       per rep, a hash of the address. Outlives the lead on purpose, so an
--                        opt-out still holds if the person is added again after an erasure.
--   autopilot_events     what happened after a send. Feeds "Sent 6 · 1 replied · 1 booked".
--   autopilot_dispatches rolling dispatch history for spacing and the mailbox allowance.
--
-- ERASURE AND PURGE: sends and events cascade with the session, so delete_session and
-- purge_expired_sessions already cover them; everything cascades with the account. do_not_contact
-- keeps no address and no name. Jobs carry only random ids and end by themselves.
--
-- NEVER TWICE: a message leaves only after autopilot_claim_send moves its row planned -> sending,
-- under the session's lock and only for the exact version that was checked. A row found in
-- 'sending' after a crash is never sent again: it becomes 'failed' / 'unsure' and the rep is asked.
--
-- LOCKS: the rule of 20261209097000 (card, session, bookings), then the address lock below, then
-- rows. autopilot_sends rows are only ever locked after those.

set local lock_timeout = '5s';

-- ------------------------------------------------------------------ tables

alter table public.sessions add column autopilot_ignored_submission_hash text;

create table public.autopilot_settings (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  enabled        boolean not null default false,
  -- Only people met after this are ever planned: switching on never mails old leads.
  enabled_at     timestamptz,
  send_minute    integer not null default 540 check (send_minute between 0 and 1439),
  approved_count integer not null default 0 check (approved_count >= 0),
  paused_at      timestamptz,
  bounce_paused  boolean not null default false,
  bounce_epoch   integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint autopilot_settings_enabled check (not enabled or enabled_at is not null)
);

create table public.mailbox_connections (
  user_id              uuid primary key references auth.users(id) on delete cascade,
  connection_id        uuid not null default gen_random_uuid(),
  provider             text not null check (provider in ('google', 'microsoft', 'fake')),
  address              text not null check (char_length(address) between 3 and 254),
  status               text not null default 'connected'
                         check (status in ('connected', 'disconnected')),
  -- Ciphertext only (lib/mailbox/crypto.ts). The prefix check refuses a plain token by mistake.
  refresh_token_cipher text check (refresh_token_cipher like 'v1.%'),
  access_token_cipher  text check (access_token_cipher like 'v1.%'),
  access_expires_at    timestamptz,
  sender_checked_at    timestamptz,
  sender_auth          jsonb,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table public.do_not_contact (
  user_id      uuid not null references auth.users(id) on delete cascade,
  address_hash text not null check (address_hash ~ '^[0-9a-f]{64}$'),
  reason       text not null check (reason in ('opted_out', 'bounced')),
  created_at   timestamptz not null default now(),
  bounce_epoch integer,
  primary key (user_id, address_hash)
);

create table public.autopilot_sends (
  id                    uuid primary key default gen_random_uuid(),
  session_id            uuid not null references public.sessions(id) on delete cascade,
  user_id               uuid not null references auth.users(id) on delete cascade,
  kind                  text not null check (kind in ('first', 'nudge')),
  state                 text not null
                          check (state in ('planned', 'held', 'sending', 'sent', 'stopped', 'failed')),
  -- Why it is held, stopped or failed.
  reason                text check (char_length(reason) between 1 and 40),
  due_at                timestamptz,
  -- Only this version may go out on a day Autopilot normally skips.
  send_now_version      integer,
  limit_deferred        boolean not null default false,
  subject               text check (char_length(subject) <= 200),
  body                  text check (char_length(body) <= 4000),
  to_email              text check (char_length(to_email) <= 254),
  to_hash               text check (to_hash ~ '^[0-9a-f]{64}$'),
  -- What the text was written from; a different key at send time means "write it again".
  source_key            text,
  edited_at             timestamptz,
  approved_at           timestamptz,
  batch_review_required boolean not null default false,
  counted_approval      boolean not null default false,
  rep_hold              boolean not null default false,
  -- Doubts the rep has settled for this address ("It's a work email").
  cleared               text[] not null default '{}',
  no_reply_confirmed_at timestamptz,
  -- Every change moves this on, so a send checked against an older version is refused.
  version               integer not null default 1,
  idempotency_key       uuid not null default gen_random_uuid() unique,
  provider_message_id   text,
  sending_at            timestamptz,
  attempt_id            uuid,
  dispatched_at         timestamptz,
  sending_connection_id uuid,
  sent_at               timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint autopilot_sends_one_per_kind unique (session_id, kind),
  constraint autopilot_sends_planned check (
    state <> 'planned' or (due_at is not null and body is not null and subject is not null
                           and to_hash is not null)),
  constraint autopilot_sends_reason check (state not in ('held', 'stopped', 'failed') or reason is not null),
  constraint autopilot_sends_sending check (state <> 'sending' or sending_at is not null),
  constraint autopilot_sends_sent check ((state = 'sent') = (sent_at is not null))
);
-- "Mine, by state, soonest first" (also covers the user_id foreign key).
create index autopilot_sends_rep on public.autopilot_sends(user_id, state, due_at);
create index autopilot_sends_address on public.autopilot_sends(user_id, to_hash);

-- Dispatch history survives removal of a lead and reconnection of the same mailbox.
-- It holds only the rep's salted mailbox key, with no recipient or message content.
create table public.autopilot_dispatches (
  attempt_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  mailbox_key text not null,
  dispatched_at timestamptz not null,
  finished_at timestamptz,
  counted boolean not null default true
);
create index autopilot_dispatches_rep on public.autopilot_dispatches(user_id, dispatched_at desc);
create index autopilot_sends_recent on public.autopilot_sends(user_id, sent_at desc)
  where state = 'sent';

create table public.autopilot_events (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  send_id    uuid references public.autopilot_sends(id) on delete cascade,
  kind       text not null check (kind in ('sent', 'replied', 'booked', 'opted_out', 'bounced')),
  created_at timestamptz not null default now()
);
create index autopilot_events_rep on public.autopilot_events(user_id, created_at desc);
create index autopilot_events_send on public.autopilot_events(send_id);
create index autopilot_events_session on public.autopilot_events(session_id);
-- Each outcome counts once per lead; a send once per message.
create unique index autopilot_events_outcome_once
  on public.autopilot_events(session_id, kind) where kind <> 'sent';
create unique index autopilot_events_sent_once
  on public.autopilot_events(send_id) where kind = 'sent';

create trigger autopilot_settings_updated_at before update on public.autopilot_settings
  for each row execute function public.set_updated_at();
create trigger mailbox_connections_updated_at before update on public.mailbox_connections
  for each row execute function public.set_updated_at();
create trigger autopilot_sends_updated_at before update on public.autopilot_sends
  for each row execute function public.set_updated_at();

-- ------------------------------------------------------------------ access

alter table public.autopilot_settings  enable row level security;
alter table public.mailbox_connections enable row level security;
alter table public.do_not_contact      enable row level security;
alter table public.autopilot_sends     enable row level security;
alter table public.autopilot_events    enable row level security;
alter table public.autopilot_dispatches enable row level security;

create policy autopilot_settings_owner on public.autopilot_settings
  for select to authenticated using (user_id = (select auth.uid()));
create policy do_not_contact_owner on public.do_not_contact
  for select to authenticated using (user_id = (select auth.uid()));
create policy autopilot_sends_owner on public.autopilot_sends
  for select to authenticated using (
    user_id = (select auth.uid())
    and exists (select 1 from public.sessions s
                 where s.id = autopilot_sends.session_id and s.user_id = (select auth.uid())));
create policy autopilot_events_owner on public.autopilot_events
  for select to authenticated using (
    user_id = (select auth.uid())
    and exists (select 1 from public.sessions s
                 where s.id = autopilot_events.session_id and s.user_id = (select auth.uid())));
-- mailbox_connections has no policy on purpose: tokens, even encrypted, are never read by a rep.

-- Like every table since T-017 (20261204090000): the API roles get nothing.
revoke all on public.autopilot_settings, public.mailbox_connections, public.do_not_contact,
  public.autopilot_sends, public.autopilot_events, public.autopilot_dispatches from public, anon, authenticated;
grant all on public.autopilot_settings, public.mailbox_connections, public.do_not_contact,
  public.autopilot_sends, public.autopilot_events, public.autopilot_dispatches to service_role;

-- ------------------------------------------------------------------ helpers

-- Salted with the rep, so two reps' lists cannot be compared.
create function public.autopilot_address_hash(p_user_id uuid, p_email text)
returns text
language sql immutable
set search_path = public, pg_temp
as $fn$
  select case when nullif(btrim(p_email), '') is not null then
    encode(sha256(convert_to(p_user_id::text || ':' || lower(btrim(p_email)), 'UTF8')), 'hex') end;
$fn$;

-- After the session lock: two leads with one address, or a send and an opt-out, take turns.
create function public.autopilot_lock_address(p_hash text)
returns void
language plpgsql
set search_path = public, pg_temp
as $fn$ begin
  if p_hash is not null then
    perform pg_advisory_xact_lock(hashtextextended('address:' || p_hash, 0));
  end if;
end $fn$;

-- No session_id on the job: the one-live-job-per-session index would drop a plan asked for while
-- another is running, and with it the newest change. Extra runs change nothing.
create function public.autopilot_queue_plan(
  p_session_id uuid, p_user_id uuid, p_kind text, p_at timestamptz
) returns void
language sql
set search_path = public, pg_temp
as $fn$
  insert into public.jobs(type, user_id, payload, run_after)
  values ('autopilot_plan', p_user_id,
          jsonb_build_object('session_id', p_session_id, 'kind', p_kind), p_at);
$fn$;

-- Ends everything waiting for this lead up to the dispatch decision.
create function public.autopilot_stop(p_session_id uuid, p_reason text, p_keep_send_id uuid default null)
returns void
language sql
set search_path = public, pg_temp
as $fn$
  update public.autopilot_sends
     set state = 'stopped', reason = p_reason, send_now_version = null, version = version + 1
   where session_id = p_session_id and
         id is distinct from p_keep_send_id and
         (state in ('planned', 'held', 'failed') or (state = 'sending' and dispatched_at is null));
$fn$;

-- Records an outcome, but only for a lead Autopilot has written to.
create function public.autopilot_note(p_session_id uuid, p_kind text)
returns void
language sql
set search_path = public, pg_temp
as $fn$
  insert into public.autopilot_events(session_id, user_id, send_id, kind)
  select session_id, user_id, id, p_kind from public.autopilot_sends
   where session_id = p_session_id and state = 'sent'
   order by sent_at desc limit 1
  on conflict do nothing;
$fn$;

-- ------------------------------------------------------------------ facts

-- The finder migration adds its accepted addresses as a fallback here.
create function public.autopilot_rep_email(p_session public.sessions)
returns text language sql stable set search_path = public, pg_temp as $$
  select nullif(btrim(p_session.prospect_email), '');
$$;

-- Everything the decision needs, read in one statement. Null when the lead is not the rep's.
-- The rep's typed notes are left out: only whether there is a conversation is reported.
create function public.autopilot_facts(p_session_id uuid, p_user_id uuid, p_kind text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with s as (
    select lead.*, public.autopilot_rep_email(lead) as rep_email
    from public.sessions lead where id = p_session_id and user_id = p_user_id
  ), addresses as (
    select array_remove(array[
             public.autopilot_address_hash(p_user_id, s.rep_email),
             public.autopilot_address_hash(p_user_id, s.prospect_submitted_email)], null) as hashes,
           array_remove(array[lower(s.rep_email),
                              nullif(lower(btrim(s.prospect_submitted_email)), '')], null) as emails
      from s
  ), same_address as (
    select o.id, o.followup_outcome
      from s cross join addresses a
      join public.sessions o on o.user_id = p_user_id
     where o.id <> s.id and o.status = 'active' and o.erasure_requested_at is null
       and (lower(public.autopilot_rep_email(o)) = any(a.emails)
            or lower(btrim(o.prospect_submitted_email)) = any(a.emails))
  ), facts as (
  select jsonb_build_object(
    'session', jsonb_build_object(
      'id', s.id, 'user_id', s.user_id, 'status', s.status,
      'erasure_requested_at', s.erasure_requested_at,
      'registered_at', s.registered_at,
      'details_revision', s.details_revision,
      'details_completed_at', s.details_completed_at,
      'prospect_name', s.prospect_name,
      'prospect_company', s.prospect_company,
      'prospect_email', s.rep_email,
      'prospect_submitted_email', s.prospect_submitted_email,
      'email_copy_only', coalesce(consent.version = 'offer-copy-2026-12-24', false),
      'prospect_consent_at', case when consent.version is distinct from 'offer-copy-2026-12-24'
                                  then s.prospect_consent_at end,
      'callback_requested', nullif(btrim(s.prospect_submitted_email), '') is not null
        and coalesce(consent.source = 'prospect_page' and consent.version = 'offer-reply-2026-12-24', false),
      'prospect_website', s.prospect_website,
      'problems', to_jsonb(s.problems),
      'has_typed_conversation', nullif(btrim(s.custom_problems), '') is not null,
      'enrichment_status', s.enrichment_status,
      'generated_pitch', s.generated_pitch,
      'rep_pitch', s.rep_pitch,
      'pitch_approved_revision', s.pitch_approved_revision,
      'followup_sent_at', s.followup_sent_at,
      'followup_outcome', s.followup_outcome),
    'booked', exists (select 1 from public.bookings b
                       where b.status in ('confirmed', 'rescheduled')
                         and (b.session_id = s.id or b.session_id in (select id from same_address))),
    'asked', exists (select 1 from public.prospect_requests r
                      where r.status in ('open', 'done')
                        and (r.session_id = s.id or r.session_id in (select id from same_address)))
             or exists (select 1 from same_address where followup_outcome = 'replied'),
    'do_not_contact', (select d.reason from public.do_not_contact d
                        where d.user_id = p_user_id and d.address_hash = any(a.hashes)
                        order by d.reason desc limit 1),
    'handed_off', exists (
      select 1 from public.followup_events e
       where e.session_id = s.id and e.kind = 'handed_off'
         and not exists (select 1 from public.followup_events n where n.handoff_id = e.id and n.kind = 'not_sent')),
    'earlier_contact', exists (
        select 1 from public.autopilot_sends o
         where o.user_id = p_user_id and o.session_id <> s.id and o.to_hash = any(a.hashes)
           and (o.state in ('sending', 'sent')
                or (o.dispatched_at is not null and o.sending_at is not null)))
      or exists (
        select 1 from public.sessions o
         where o.user_id = p_user_id and o.id <> s.id
           and (o.followup_sent_at is not null or o.followup_outcome is not null
                or exists (select 1 from public.bookings b where b.session_id = o.id
                             and b.status in ('confirmed', 'rescheduled')))
           and (lower(public.autopilot_rep_email(o)) = any(a.emails)
                or lower(btrim(o.prospect_submitted_email)) = any(a.emails))),
    'card', (select jsonb_build_object('code', c.code, 'status', c.status,
                      'written_at', c.written_at, 'verified_at', c.verified_at,
                      'screen_issued_at', c.screen_issued_at,
                      'prospect_details_removed', c.prospect_details_removed)
               from public.cards c where c.id = s.card_id),
    'event_name', (select e.name from public.events e where e.id = s.event_id),
    'rep', (select jsonb_build_object('full_name', p.full_name, 'title', p.title,
                     'linkedin_url', p.linkedin_url, 'booking_url', p.booking_url,
                     'timezone', p.timezone, 'review_before_live', p.review_before_live)
              from public.profiles p where p.id = p_user_id),
    'business_name', (select b.company_name from public.business_profiles b where b.user_id = p_user_id),
    'settings', (select jsonb_build_object('enabled', t.enabled, 'enabled_at', t.enabled_at,
                          'send_minute', t.send_minute, 'approved_count', t.approved_count,
                          'paused_at', t.paused_at)
                   from public.autopilot_settings t where t.user_id = p_user_id),
    'mailbox', (select jsonb_build_object('id', m.connection_id, 'provider', m.provider,
                         'address', m.address, 'status', m.status)
                  from public.mailbox_connections m where m.user_id = p_user_id),
    'send', (select to_jsonb(x) from public.autopilot_sends x
              where x.session_id = s.id and x.kind = p_kind),
    'first', case when p_kind = 'nudge' then
               (select to_jsonb(x) from public.autopilot_sends x
                 where x.session_id = s.id and x.kind = 'first') end
  ) as data
  from s cross join addresses a
  -- A phone-only save keeps the old email. It cannot change what that address was given for.
  left join lateral (
    select e.meta->>'source' as source, e.meta->>'consent_version' as version
      from public.session_events e
     where e.session_id = s.id and e.type = 'contact_captured'
       and e.occurred_at <= s.prospect_consent_at
       and e.meta->>'email_supplied' is distinct from 'false'
     order by e.occurred_at desc, e.id desc limit 1
  ) consent on true
  )
  select data || jsonb_build_object(
    'send_snapshot', encode(sha256(convert_to((data - 'send')::text, 'UTF8')), 'hex'))
    from facts;
$fn$;

-- Keep the visitor's original submission and its consent on record. A rep's
-- correction enters the usual saved-address checks without borrowing that consent.
create function public.autopilot_plan_facts(p_session_id uuid, p_user_id uuid, p_kind text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $fn$
  select case when s.autopilot_ignored_submission_hash =
    public.autopilot_address_hash(p_user_id, s.prospect_submitted_email)
    then jsonb_set(f.data, '{session}', f.data->'session' ||
      jsonb_build_object('prospect_submitted_email', null, 'prospect_consent_at', null, 'callback_requested', false))
    else f.data end
  from public.sessions s
  cross join lateral (select public.autopilot_facts(p_session_id, p_user_id, p_kind) as data) f
  where s.id = p_session_id and s.user_id = p_user_id;
$fn$;

-- ------------------------------------------------------------------ plan

-- Writes the plan for one message and, when it is to go out, the job that sends THIS version.
-- Null (nothing written) when the lead or the row changed since it was read: read again.
create function public.autopilot_save_plan(
  p_session_id       uuid,
  p_user_id          uuid,
  p_kind             text,
  p_expected_version integer, -- null: no row was there
  p_details_revision integer,
  p_state            text,
  p_reason           text,
  p_due_at           timestamptz,
  p_subject          text,
  p_body             text,
  p_to_email         text,
  p_source_key       text,
  p_keep_text        boolean, -- the rep's edited words stay
  p_keep_approval    boolean
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_row public.autopilot_sends;
  v_hash text := public.autopilot_address_hash(p_user_id, p_to_email);
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null or v_session.details_revision <> p_details_revision then return null; end if;
  if p_state not in ('planned', 'held', 'stopped') then
    raise exception 'invalid_state' using errcode = '22023';
  end if;

  select * into v_row from public.autopilot_sends
   where session_id = p_session_id and kind = p_kind for update;
  if found then
    if v_row.version is distinct from p_expected_version
       or v_row.state not in ('planned', 'held') then return null; end if;
    update public.autopilot_sends
       set state = p_state, reason = p_reason,
           due_at = case when p_state = 'planned' and limit_deferred
                         then greatest(p_due_at, due_at) else p_due_at end,
           limit_deferred = limit_deferred and p_state = 'planned',
           send_now_version = null,
           subject = case when p_keep_text then subject else p_subject end,
           body = case when p_keep_text then body else p_body end,
           edited_at = case when p_keep_text then edited_at end,
           approved_at = case when p_keep_approval then approved_at end,
           -- What the rep settled was about that name and address (the key's first part), not new ones.
           cleared = case when split_part(source_key, '.', 1) = split_part(p_source_key, '.', 1)
                          then cleared else '{}' end,
           to_email = p_to_email, to_hash = v_hash, source_key = p_source_key, version = version + 1
     where id = v_row.id
    returning * into v_row;
  else
    if p_expected_version is not null then return null; end if;
    insert into public.autopilot_sends
      (session_id, user_id, kind, state, reason, due_at, subject, body, to_email, to_hash, source_key)
    values (p_session_id, p_user_id, p_kind, p_state, p_reason, p_due_at, p_subject, p_body, p_to_email, v_hash,
            p_source_key)
    returning * into v_row;
  end if;

  if v_row.state = 'planned' then
    insert into public.jobs(type, user_id, payload, run_after)
    values ('autopilot_send', p_user_id,
            jsonb_build_object('send_id', v_row.id, 'version', v_row.version), v_row.due_at);
  end if;
  return v_row.version;
end $fn$;

-- ------------------------------------------------------------------ claim and finish

-- Reserve a planned send or authorize its reserved attempt for dispatch. Both calls recheck the
-- lead and the mailbox under the locks. Stop and closing signals can still cancel a reservation.
create function public.autopilot_claim_send(
  p_send_id          uuid,
  p_user_id          uuid,
  p_version          integer,
  p_details_revision integer,
  p_to_email         text,
  p_connection_id    uuid,
  p_from_email       text,
  p_attempt_id       uuid,
  p_dispatch         boolean,
  p_send_snapshot    text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_sid uuid;
  v_session public.sessions;
  v_send public.autopilot_sends;
  v_settings public.autopilot_settings;
  v_hash text := public.autopilot_address_hash(p_user_id, p_to_email);
  v_rep_email text;
  v_facts jsonb;
  v_callback boolean;
  v_now timestamptz;
  v_mailbox_key text;
  v_next timestamptz;
  v_zone text;
  v_day date;
  v_pace constant interval := interval '45 seconds';
  v_daily_limit constant int := 40;
begin
  select session_id into v_sid from public.autopilot_sends where id = p_send_id and user_id = p_user_id;
  if v_sid is null or p_attempt_id is null then return 'gone'; end if;
  perform public.lock_session_tree(v_sid); -- advisory locks before any row lock
  v_session := public.followup_own_session(v_sid, p_user_id);
  if v_session.id is null then return 'gone'; end if;
  perform public.autopilot_lock_address(v_hash);

  select * into v_send from public.autopilot_sends where id = p_send_id for update;
  if not found then return 'gone'; end if;
  if p_dispatch then
    if v_send.state <> 'sending' or v_send.attempt_id is distinct from p_attempt_id
       or v_send.dispatched_at is not null then return 'not_planned'; end if;
  elsif v_send.state <> 'planned' then
    return 'not_planned';
  end if;
  if v_send.version <> p_version or v_session.details_revision <> p_details_revision then
    return 'changed';
  end if;
  if v_send.due_at > now() then return 'not_due'; end if;
  -- Recheck address provenance as well as the value. Consent can change without a details edit.
  if v_hash is null or v_hash is distinct from v_send.to_hash then return 'changed'; end if;
  v_rep_email := public.autopilot_rep_email(v_session);
  v_facts := public.autopilot_plan_facts(v_sid, p_user_id, v_send.kind);
  if lower(btrim(p_to_email)) is distinct from lower(v_rep_email)
     and (v_facts->'session'->>'prospect_consent_at' is null
          or lower(btrim(p_to_email)) is distinct from lower(btrim(v_facts->'session'->>'prospect_submitted_email')))
  then return 'changed'; end if;
  v_callback := coalesce(v_facts->'session'->>'callback_requested' = 'true', false);
  if v_callback then
    if lower(btrim(p_to_email)) is distinct from lower(btrim(v_session.prospect_submitted_email))
    then return 'changed'; end if;
    if v_send.kind = 'nudge' then return 'closed'; end if;
  end if;
  if not coalesce(
      v_callback or (v_facts->'session'->>'prospect_consent_at' is not null
       and lower(btrim(p_to_email)) = lower(btrim(v_session.prospect_submitted_email))
       and lower(btrim(p_to_email)) = lower(btrim(v_session.prospect_email)))
      or (lower(btrim(p_to_email)) = lower(v_rep_email)
          and (v_facts->'session'->>'rep_email_reviewed' = 'true'
            or v_facts->'session'->>'capture_email_shared' = 'true')), false)
     and not ('unconfirmed_address' = any(v_send.cleared) or exists (
       select 1 from public.autopilot_sends
        where session_id = v_sid and v_send.kind = 'nudge' and kind = 'first'
          and state = 'sent' and to_hash = v_hash and 'unconfirmed_address' = any(cleared)))
  then return 'changed'; end if;

  select * into v_settings from public.autopilot_settings where user_id = p_user_id for update;
  if not found or not v_settings.enabled or v_settings.paused_at is not null then return 'off'; end if;
  if v_send.approved_at is null and (v_settings.approved_count < 3 or v_send.counted_approval or v_send.batch_review_required)
  then return 'needs_approval'; end if;
  if v_send.rep_hold then return 'changed'; end if;
  perform 1 from public.mailbox_connections
   where user_id = p_user_id and connection_id = p_connection_id and address = p_from_email
     and status = 'connected' for share;
  if not found then return 'mailbox'; end if;

  if public.followup_lead_closed(v_sid) or v_session.followup_outcome is not null
     or exists (select 1 from public.prospect_requests
                 where session_id = v_sid and status in ('open', 'done')) then return 'closed'; end if;
  if exists (select 1 from public.do_not_contact
              where user_id = p_user_id and address_hash in (
                v_hash, public.autopilot_address_hash(p_user_id, v_rep_email),
                public.autopilot_address_hash(p_user_id, v_session.prospect_submitted_email)))
  then return 'do_not_contact'; end if;
  if v_send.kind = 'first' and v_session.followup_sent_at is not null then return 'closed'; end if;
  if v_send.kind = 'nudge' and not exists (
    select 1 from public.autopilot_sends
     where session_id = v_sid and kind = 'first' and state = 'sent' and to_hash = v_hash)
  then return 'changed'; end if;
  if v_send.kind = 'first' and not ('earlier_contact' = any(v_send.cleared)) and exists (
    select 1 from public.autopilot_sends
     where user_id = p_user_id and session_id <> v_sid and to_hash = v_hash
       and (state in ('sending', 'sent') or (dispatched_at is not null and sending_at is not null)))
  then return 'earlier_contact'; end if;

  -- Compare every input to the worker's decision. The send row itself is guarded by its
  -- version and attempt ID and is excluded because reserving it is an expected change.
  if (v_facts->>'send_snapshot')
       is distinct from p_send_snapshot then return 'changed'; end if;

  -- The settings lock serializes reservations and dispatch across this rep's workers.
  -- Take the clock after any lock wait. Key the rolling limit to the mailbox address,
  -- so refreshing a connection cannot reset the allowance.
  v_now := clock_timestamp();
  v_mailbox_key := public.autopilot_address_hash(p_user_id, p_from_email);
  select coalesce(max(finished_at), '-infinity'::timestamptz) into v_next
    from public.autopilot_dispatches
    where user_id = p_user_id and dispatched_at > v_now - interval '10 minutes'
      and finished_at is not null;
  if v_next + v_pace > v_now or exists (
    select 1 from public.autopilot_dispatches
    where user_id = p_user_id and finished_at is null
      and dispatched_at > v_now - interval '10 minutes'
  ) then return 'paced'; end if;

  select coalesce(finished_at, dispatched_at) + interval '24 hours' into v_next
    from public.autopilot_dispatches
   where user_id = p_user_id and mailbox_key = v_mailbox_key and counted
     and coalesce(finished_at, dispatched_at) > v_now - interval '24 hours'
   order by coalesce(finished_at, dispatched_at) desc
   offset (v_daily_limit - 1) limit 1;
  if v_next is not null and not p_dispatch then
    v_zone := v_facts->'rep'->>'timezone';
    if not exists (select 1 from pg_timezone_names where name = v_zone) then v_zone := 'UTC'; end if;
    v_day := greatest((v_now at time zone v_zone)::date + 1, (v_next at time zone v_zone)::date);
    -- Same allowed calendar days as schedule.ts.
    while extract(isodow from v_day) > 5 or to_char(v_day, 'MM-DD') in ('12-25', '12-26', '01-01')
    loop
      v_day := v_day + 1;
    end loop;
    v_next := greatest(v_next, (v_day + make_interval(mins => v_settings.send_minute)) at time zone v_zone);
    update public.autopilot_sends
       set due_at = v_next, limit_deferred = true, send_now_version = null, version = version + 1
     where id = p_send_id returning * into v_send;
    insert into public.jobs(type, user_id, payload, run_after)
    values ('autopilot_send', p_user_id,
            jsonb_build_object('send_id', v_send.id, 'version', v_send.version), v_next);
    return 'daily_limit';
  elsif v_next is not null then
    -- Another attempt used the last slot between this reservation and dispatch.
    return 'paced';
  end if;

  if p_dispatch then
    insert into public.autopilot_dispatches(attempt_id, user_id, mailbox_key, dispatched_at)
    values (p_attempt_id, p_user_id, v_mailbox_key, v_now);
    delete from public.autopilot_dispatches
     where user_id = p_user_id and dispatched_at < v_now - interval '25 hours';
    update public.autopilot_sends set dispatched_at = v_now where id = p_send_id;
    return 'dispatched';
  end if;
  -- Due jobs can be picked up by any worker. Send now goes first, then the oldest
  -- meeting with a job for the current version that can run.
  if exists (
    select 1 from public.autopilot_sends q
    join public.sessions s on s.id = q.session_id and s.user_id = p_user_id
    where q.user_id = p_user_id and q.state = 'planned' and q.due_at <= v_now
      and q.due_at >= v_now - interval '3 hours'
      and s.status = 'active' and s.erasure_requested_at is null
      and not q.rep_hold
      and (q.approved_at is not null or
           (v_settings.approved_count >= 3 and not q.counted_approval and not q.batch_review_required))
      and (q.send_now_version is distinct from q.version, s.registered_at, q.id)
          < (v_send.send_now_version is distinct from v_send.version, v_session.registered_at, v_send.id)
      and exists (
        select 1 from public.jobs j
        where j.user_id = p_user_id and j.type = 'autopilot_send' and j.run_after <= v_now
          and j.payload @> jsonb_build_object('send_id', q.id, 'version', q.version)
          and (j.status = 'queued' or
               -- Same worker lock lifetime as the jobs cron reaper.
               (j.status = 'running' and j.locked_at >= v_now - interval '10 minutes'))
      )
  ) then return 'paced'; end if;
  update public.autopilot_sends
     set state = 'sending', sending_at = now(), attempt_id = p_attempt_id,
         dispatched_at = null, sending_connection_id = p_connection_id
   where id = p_send_id;
  return 'claimed';
end $fn$;

create index autopilot_stale_sends on public.autopilot_sends(sending_at, id) where state = 'sending';

-- What the mailbox said. Only a row in 'sending' can be finished, once.
--   sent      it left. The lead counts as followed up; a first message queues the nudge's plan.
--   not_sent  the mailbox certainly refused it for now: planned again, same version.
--   refused   certainly not sent and trying again will not help.
--   unsure    it may have left. Never sent again; the rep looks in their Sent folder.
--   mailbox   the mailbox no longer lets us in: certainly not sent.
create function public.autopilot_finish(
  p_send_id uuid, p_user_id uuid, p_attempt_id uuid, p_outcome text, p_provider_message_id text default null
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_sid uuid;
  v_send public.autopilot_sends;
  v_closed boolean;
begin
  if p_outcome not in ('sent', 'not_sent', 'refused', 'unsure', 'mailbox') then
    raise exception 'invalid_outcome' using errcode = '22023';
  end if;
  select session_id into v_sid from public.autopilot_sends where id = p_send_id and user_id = p_user_id;
  if v_sid is null then return false; end if;
  perform public.lock_session_tree(v_sid); -- advisory locks before any row lock
  -- Not followup_own_session: what already happened is recorded even while a removal is pending.
  perform 1 from public.sessions where id = v_sid for update;
  if not found then return false; end if;

  update public.autopilot_sends
     set state = case p_outcome when 'sent' then 'sent' when 'not_sent' then 'planned'
                                when 'mailbox' then 'held' else 'failed' end,
         reason = case when p_outcome in ('refused', 'unsure', 'mailbox') then p_outcome end,
         sent_at = case when p_outcome = 'sent' then now() end,
         sending_at = case when p_outcome in ('sent', 'unsure') then sending_at end,
         provider_message_id = coalesce(p_provider_message_id, provider_message_id)
   where id = p_send_id and state = 'sending' and attempt_id is not distinct from p_attempt_id
  returning * into v_send;
  if not found then return false; end if;

  update public.autopilot_dispatches
     set finished_at = coalesce(finished_at, clock_timestamp()),
         counted = p_outcome in ('sent', 'unsure')
   where attempt_id = p_attempt_id and user_id = p_user_id;

  if p_outcome = 'mailbox' then
    update public.mailbox_connections set status = 'disconnected'
     where user_id = p_user_id and connection_id = v_send.sending_connection_id;
  end if;

  v_closed := public.followup_lead_closed(v_sid)
    or exists (select 1 from public.prospect_requests
                where session_id = v_sid and status in ('open', 'done'))
    or exists (select 1 from public.sessions
                where id = v_sid and (status <> 'active' or erasure_requested_at is not null
                                      or followup_outcome is not null));
  -- The lead closed while the message was leaving: nothing may wait on it any more.
  if v_send.state in ('planned', 'held', 'failed') and v_closed then
    -- An uncertain result already cannot retry. Keep the rep's ability to mark it sent.
    perform public.autopilot_stop(v_sid, 'closed', case when p_outcome = 'unsure' then v_send.id end);
    return true;
  end if;

  if p_outcome = 'sent' then
    insert into public.autopilot_events(session_id, user_id, send_id, kind)
    values (v_sid, p_user_id, p_send_id, 'sent') on conflict do nothing;
    if v_send.kind = 'first' then
      -- The row above is already 'sent', so the trigger below does not take this for a send by hand.
      update public.sessions set followup_sent_at = coalesce(followup_sent_at, now())
       where id = v_sid and status = 'active' and erasure_requested_at is null;
      if not v_closed then
        -- Looked at early on the third day, so the nudge can go at that day's send time.
        perform public.autopilot_queue_plan(v_sid, p_user_id, 'nudge',
                                            now() + interval '3 days' - interval '4 hours');
      end if;
    end if;
    insert into public.session_events(session_id, type, meta)
    values (v_sid, 'followup_sent', jsonb_build_object('channel', 'email', 'by', 'autopilot'));
  elsif p_outcome = 'not_sent' then
    null; -- the job that claimed it tries again
  end if;
  return true;
end $fn$;

-- A final-attempt crash can dead-letter the job. The cron sweep has no send path:
-- finish rechecks the attempt under the session locks and only records uncertainty.
create function public.autopilot_recover_stale()
returns integer language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  candidate record;
  recovered integer := 0;
begin
  for candidate in
    select id, user_id, attempt_id from public.autopilot_sends
     where state = 'sending' and sending_at < now() - interval '10 minutes'
     order by sending_at, id limit 50
  loop
    if public.autopilot_finish(candidate.id, candidate.user_id, candidate.attempt_id, 'unsure') then
      recovered := recovered + 1;
    end if;
  end loop;
  return recovered;
end $fn$;

-- ------------------------------------------------------------------ what the rep does

-- One tap from the rep. 'ok', or why nothing changed: 'gone', 'changed' (what they saw is out of
-- date), 'sending' or 'sent' (too late), 'paused', 'mailbox', 'limit', 'invalid'. A release only marks the
-- row; the plan job it queues (and the route, straight away) decides everything again.
create function public.autopilot_rep_action(
  p_session_id uuid, p_user_id uuid, p_kind text, p_action text,
  p_version integer default null, p_subject text default null, p_body text default null,
  p_snapshot text default null
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_row public.autopilot_sends;
  v_facts jsonb;
  v_approved_count integer;
  v_address text;
  v_plan boolean := true;
begin
  perform public.lock_session_tree(p_session_id); -- advisory locks before any row lock
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return 'gone'; end if;
  select * into v_row from public.autopilot_sends
   where session_id = p_session_id and kind = p_kind and user_id = p_user_id for update;

  if not found then
    -- Hold works before anything is planned: the row keeps the wish.
    if p_action <> 'hold' or p_kind <> 'first' then return 'gone'; end if;
    insert into public.autopilot_sends(session_id, user_id, kind, state, reason, rep_hold)
    values (p_session_id, p_user_id, 'first', 'held', 'rep_hold', true);
    return 'ok';
  end if;
  if v_row.state = 'sent' or (
    v_row.state = 'sending' and (v_row.dispatched_at is not null or p_action not in ('stop', 'hold'))
  ) then return v_row.state; end if;
  if v_row.state = 'stopped' then return 'gone'; end if;
  -- Stop and Hold always work. Anything that lets a message go needs what the rep was looking at.
  if p_action not in ('stop', 'hold') and p_version is distinct from v_row.version then
    return 'changed';
  end if;

  if p_action = 'stop' then
    update public.autopilot_sends
       set state = 'stopped', reason = 'rep', send_now_version = null, version = version + 1
     where id = v_row.id;
    v_plan := false;
  elsif p_action = 'hold' and v_row.state in ('planned', 'held', 'sending') then
    update public.autopilot_sends
       set state = 'held', reason = 'rep_hold', rep_hold = true, send_now_version = null, version = version + 1
     where id = v_row.id;
    v_plan := false;
  elsif p_action = 'release' and v_row.rep_hold then
    update public.autopilot_sends set rep_hold = false, reason = 'checking', version = version + 1
     where id = v_row.id;
  elsif (p_action = 'approve' and v_row.state = 'held' and v_row.reason = 'needs_approval')
     or (p_action = 'send_now' and v_row.kind = 'first' and v_row.state = 'planned') then
    if p_action = 'send_now' then
      if v_row.send_now_version = v_row.version then return 'changed'; end if;
      perform 1 from public.autopilot_settings
       where user_id = p_user_id and enabled and paused_at is null for update;
      if not found then return 'paused'; end if;
      select address into v_address from public.mailbox_connections
       where user_id = p_user_id and status = 'connected' for share;
      if not found then return 'mailbox'; end if;
      -- The same allowance as autopilot_claim_send, so the rep is not told it is going out now.
      if 40 <= (select count(*) from public.autopilot_dispatches
                 where user_id = p_user_id and counted
                   and mailbox_key = public.autopilot_address_hash(p_user_id, v_address)
                   and coalesce(finished_at, dispatched_at) > clock_timestamp() - interval '24 hours')
      then return 'limit'; end if;
      v_facts := public.autopilot_plan_facts(p_session_id, p_user_id, p_kind);
      if v_facts->>'do_not_contact' is not null then return 'gone'; end if;
      if p_snapshot is null or p_snapshot is distinct from (v_facts->>'send_snapshot')
      then return 'changed'; end if;
    end if;
    if not v_row.counted_approval then
      update public.autopilot_settings set approved_count = approved_count + 1
       where user_id = p_user_id and approved_count < 3
      returning approved_count into v_approved_count;
    end if;
    update public.autopilot_sends
       set approved_at = now(), counted_approval = true, version = version + 1,
           reason = case when p_action = 'approve' then 'checking' end,
           due_at = case when p_action = 'send_now' then clock_timestamp() else due_at end,
           send_now_version = case when p_action = 'send_now' then version + 1 end,
           limit_deferred = limit_deferred and p_action <> 'send_now'
     where id = v_row.id
    returning * into v_row;
    if p_action = 'send_now' then
      insert into public.jobs(type, user_id, payload, run_after)
      values ('autopilot_send', p_user_id,
              jsonb_build_object('send_id', v_row.id, 'version', v_row.version), v_row.due_at);
      if v_approved_count = 3 then
        perform public.autopilot_replan(p_user_id, array['needs_approval']);
      end if;
      v_plan := false;
    end if;
  elsif p_action = 'clear' and v_row.state = 'held'
        and v_row.reason in ('doubtful_name', 'unknown_address', 'unconfirmed_address', 'earlier_contact') then
    update public.autopilot_sends
       set cleared = array_append(cleared, v_row.reason), reason = 'checking', version = version + 1
     where id = v_row.id;
  elsif p_action = 'no_reply' and v_row.kind = 'nudge' and v_row.state = 'held'
        and v_row.reason = 'reply_unknown' then
    update public.autopilot_sends
       set no_reply_confirmed_at = now(), reason = 'checking', version = version + 1
     where id = v_row.id;
  elsif p_action = 'edit' and v_row.state in ('planned', 'held') and v_row.body is not null
        and nullif(btrim(p_body), '') is not null and nullif(btrim(p_subject), '') is not null then
    v_plan := coalesce(v_row.send_now_version = v_row.version, false);
    update public.autopilot_sends
       set subject = btrim(p_subject), body = btrim(p_body), edited_at = now(), version = version + 1,
           state = case when send_now_version = version then 'held' else state end,
           reason = case when send_now_version = version then 'checking' else reason end,
           due_at = case when send_now_version = version then null else due_at end,
           send_now_version = null
     where id = v_row.id
    returning * into v_row;
    if v_row.state = 'planned' then
      insert into public.jobs(type, user_id, payload, run_after)
      values ('autopilot_send', p_user_id,
              jsonb_build_object('send_id', v_row.id, 'version', v_row.version), v_row.due_at);
    end if;
  elsif p_action = 'retry' and ((v_row.state = 'held' and v_row.reason = 'page_unavailable')
        or (v_row.state = 'failed' and v_row.reason = 'refused')
        or (v_row.state = 'planned' and v_row.due_at < now() - interval '3 hours')) then
    update public.autopilot_sends
       set state = 'held', reason = 'checking', send_now_version = null, version = version + 1
     where id = v_row.id;
  elsif p_action = 'mark_sent' and v_row.state = 'failed' and v_row.reason = 'unsure' then
    -- Back through the same door a normal send uses.
    update public.autopilot_sends set state = 'sending', reason = null, version = version + 1
     where id = v_row.id;
    perform public.autopilot_finish(v_row.id, p_user_id, v_row.attempt_id, 'sent');
    v_plan := false;
  else
    return 'invalid';
  end if;

  if v_plan then perform public.autopilot_queue_plan(p_session_id, p_user_id, p_kind, now()); end if;
  return 'ok';
end $fn$;

-- The server rendered the exact message and checked work-address eligibility before calling.
-- Recheck the same recipient, draft and surrounding facts under the session lock.
create function public.autopilot_batch_review(
  p_session_id uuid, p_user_id uuid, p_version integer, p_snapshot text, p_exclude boolean
) returns text language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_row public.autopilot_sends;
begin
  perform public.lock_session_tree(p_session_id);
  if (public.followup_own_session(p_session_id, p_user_id)).id is null then return 'gone'; end if;
  select * into v_row from public.autopilot_sends
   where session_id = p_session_id and user_id = p_user_id and kind = 'first' for update;
  if not found then return 'changed'; end if;
  -- Leaving someone out always wins, even when their draft changed or was planned meanwhile.
  if p_exclude then
    return public.autopilot_rep_action(p_session_id, p_user_id, 'first', 'hold', v_row.version);
  end if;
  if v_row.state <> 'held'
     or v_row.reason not in ('unconfirmed_address', 'needs_approval')
  then return 'changed'; end if;

  if v_row.version <> p_version or p_snapshot is null or p_snapshot is distinct from
     (public.autopilot_facts(p_session_id, p_user_id, 'first')->>'send_snapshot')
  then
    -- A newer draft from this review still needs its own approval after the first three.
    if not v_row.batch_review_required then
      update public.autopilot_sends set batch_review_required = true, version = version + 1
       where id = v_row.id;
    end if;
    perform public.autopilot_queue_plan(p_session_id, p_user_id, 'first', now());
    return 'changed';
  end if;

  update public.autopilot_sends
     set approved_at = now(), counted_approval = true,
         -- The rep's own wording is kept when facts change, so there is nothing new to review.
         batch_review_required = v_row.batch_review_required or v_row.edited_at is null,
         cleared = case when 'unconfirmed_address' = any(cleared) then cleared
                        else array_append(cleared, 'unconfirmed_address') end,
         reason = 'checking', version = version + 1
   where id = v_row.id;
  if not v_row.counted_approval then
    update public.autopilot_settings set approved_count = approved_count + 1
     where user_id = p_user_id and approved_count < 3;
  end if;
  perform public.autopilot_queue_plan(p_session_id, p_user_id, 'first', now());
  return 'ok';
end $fn$;
revoke execute on function public.autopilot_batch_review(uuid, uuid, integer, text, boolean)
  from public, anon, authenticated;
grant execute on function public.autopilot_batch_review(uuid, uuid, integer, text, boolean)
  to service_role;

-- Decides again for everything held for one of these reasons, and anything planned that is late.
create function public.autopilot_replan(p_user_id uuid, p_reasons text[])
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  insert into public.jobs(type, user_id, payload)
  select 'autopilot_plan', user_id, jsonb_build_object('session_id', session_id, 'kind', kind)
    from public.autopilot_sends
   where user_id = p_user_id
     and ((state = 'held' and reason = any(p_reasons)) or (state = 'planned' and due_at < now()));
  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

-- Null arguments keep what is saved.
create function public.autopilot_save_settings(
  p_user_id uuid, p_enabled boolean, p_send_minute integer, p_paused boolean
) returns public.autopilot_settings
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_row public.autopilot_settings;
  v_was_running boolean;
begin
  insert into public.autopilot_settings(user_id) values (p_user_id) on conflict do nothing;
  select * into v_row from public.autopilot_settings where user_id = p_user_id for update;
  v_was_running := v_row.enabled and v_row.paused_at is null;
  update public.autopilot_settings
     set enabled = coalesce(p_enabled, enabled),
         enabled_at = case when p_enabled and not enabled then now() else enabled_at end,
         send_minute = coalesce(p_send_minute, send_minute),
         bounce_epoch = case when p_paused = false and bounce_paused then bounce_epoch + 1
                             else bounce_epoch end,
         bounce_paused = bounce_paused and p_paused is distinct from false,
         paused_at = case when p_paused is null then paused_at
                          when p_paused then coalesce(paused_at, now()) end
   where user_id = p_user_id
  returning * into v_row;
  if v_row.enabled and v_row.paused_at is null and not v_was_running then
    perform public.autopilot_replan(p_user_id, array['paused']);
  end if;
  return v_row;
end $fn$;

-- Move waiting first messages only. Nudges keep their slot, which was set from the first send.
create function public.autopilot_set_due(p_user_id uuid, p_due_at timestamptz)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  with moved as (
    update public.autopilot_sends set due_at = p_due_at, send_now_version = null, version = version + 1
     where user_id = p_user_id and kind = 'first' and state = 'planned' and due_at > now() and not limit_deferred
    returning id, version
  )
  insert into public.jobs(type, user_id, payload, run_after)
  select 'autopilot_send', p_user_id, jsonb_build_object('send_id', id, 'version', version), p_due_at
    from moved;
  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

-- ------------------------------------------------------------------ outcomes

-- Both the rep and a mailbox that reads replies use the same outcome path.
create function public.autopilot_record_signal(
  p_session_id uuid, p_user_id uuid, p_signal text,
  p_kind text default 'first', p_version integer default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session public.sessions;
  v_send public.autopilot_sends;
  v_epoch integer;
  v_new_bounce boolean;
begin
  if p_signal not in ('replied', 'bounced') then
    raise exception 'invalid_signal' using errcode = '22023';
  end if;
  perform public.lock_session_tree(p_session_id);
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return false; end if;
  if p_signal = 'replied' then
    update public.sessions set followup_outcome = 'replied'
     where id = p_session_id and followup_outcome is null;
    return true;
  end if;

  select * into v_send from public.autopilot_sends
   where session_id = p_session_id and user_id = p_user_id and kind = p_kind and state = 'sent'
     and to_hash is not null and (p_version is null or version = p_version);
  if not found then return false; end if;
  perform public.autopilot_lock_address(v_send.to_hash);
  select bounce_epoch into v_epoch from public.autopilot_settings
   where user_id = p_user_id for update;

  insert into public.do_not_contact(user_id, address_hash, reason, bounce_epoch)
  values (p_user_id, v_send.to_hash, 'bounced', coalesce(v_epoch, 0))
  on conflict (user_id, address_hash) do update set bounce_epoch = excluded.bounce_epoch
    where do_not_contact.bounce_epoch is null;
  v_new_bounce := found;
  update public.autopilot_sends set reason = 'bounced'
   where id = v_send.id and reason is distinct from 'bounced';
  insert into public.autopilot_events(session_id, user_id, send_id, kind)
  values (p_session_id, p_user_id, v_send.id, 'bounced') on conflict do nothing;
  perform public.autopilot_stop(p_session_id, 'bounced');

  -- Resume advances the count without removing any address from do_not_contact.
  if v_new_bounce and 3 <= (
    select count(*) from (
      select to_hash, max(sent_at) as latest
        from public.autopilot_sends
       where user_id = p_user_id and state = 'sent' and to_hash is not null
       group by to_hash order by latest desc, to_hash limit 20
    ) recent
    join public.do_not_contact d on d.user_id = p_user_id and d.address_hash = recent.to_hash
    where d.bounce_epoch = v_epoch
  ) then
    update public.autopilot_settings
       set paused_at = coalesce(paused_at, clock_timestamp()), bounce_paused = true
     where user_id = p_user_id and enabled;
  end if;
  return true;
end $fn$;

-- Change just the saved email. The session's email trigger clears capture provenance,
-- and the revision change lets enrichment pick up the edit through its normal lifecycle.
create function public.autopilot_correct_address(
  p_session_id uuid, p_user_id uuid, p_kind text, p_version integer, p_old text, p_new text
) returns text language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_session public.sessions;
  v_facts jsonb;
  v_enabled boolean;
begin
  perform public.lock_session_tree(p_session_id);
  v_session := public.followup_own_session(p_session_id, p_user_id);
  if v_session.id is null then return 'gone'; end if;
  if exists (select 1 from public.deleted_session_markers
               where session_id = p_session_id and user_id = p_user_id)
  then raise exception 'lead_deleted' using errcode = 'P5A01'; end if;
  if not exists (select 1 from public.autopilot_sends
    where session_id = p_session_id and user_id = p_user_id and kind = p_kind
      and version = p_version and state = 'held' and reason = 'check_email' and to_email = p_old)
  then return 'changed'; end if;

  v_facts := public.autopilot_plan_facts(p_session_id, p_user_id, p_kind)->'session';
  if lower(p_old) is distinct from lower(btrim(coalesce(
    case when v_facts->>'prospect_consent_at' is not null
         then nullif(btrim(v_facts->>'prospect_submitted_email'), '') end,
    v_facts->>'prospect_email')))
  then return 'changed'; end if;

  select enabled into v_enabled from public.autopilot_settings
   where user_id = p_user_id for share;
  update public.sessions
     set prospect_email = nullif(p_new, ''),
         autopilot_ignored_submission_hash =
           case when lower(p_old) = lower(btrim(prospect_submitted_email))
                then public.autopilot_address_hash(p_user_id, p_old)
                else autopilot_ignored_submission_hash end,
         details_revision = details_revision + 1,
         offline_save_id = null
   where id = p_session_id and user_id = p_user_id;

  insert into public.session_events(session_id, type) values (p_session_id, 'details_saved');
  update public.autopilot_sends set reason = 'checking', version = version + 1
   where session_id = p_session_id and user_id = p_user_id and kind = p_kind;
  -- The revision trigger already queues a first message for an open, unsent lead.
  if v_session.followup_sent_at is not null or v_session.followup_outcome is not null
     or v_enabled is not true then
    perform public.autopilot_queue_plan(p_session_id, p_user_id, p_kind, now());
  end if;
  return 'ok';
end $fn$;

-- Connection writes enqueue the check atomically. Token refreshes leave it alone.
create function public.autopilot_queue_sender_check()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if new.provider <> 'fake' and new.status = 'connected'
     and (tg_op = 'INSERT' or old.connection_id is distinct from new.connection_id) then
    insert into public.jobs(type, user_id, payload)
    values ('autopilot_sender_check', new.user_id, jsonb_build_object('connection_id', new.connection_id));
  end if;
  return null;
end $fn$;
create trigger mailbox_sender_check after insert or update of connection_id on public.mailbox_connections
  for each row execute function public.autopilot_queue_sender_check();

-- The person asked not to be written to. Works from the address hash in their link, so it holds
-- even when the lead has since been erased. Safe to repeat.
create function public.autopilot_opt_out(p_user_id uuid, p_address_hash text, p_address_only boolean default false)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
  v_ids uuid[];
  v_cards uuid[];
  v_locked_ids uuid[];
  v_locked_cards uuid[];
begin
  if p_address_only then
    -- The address-level stop is still authoritative if lead edits keep racing the retry.
    perform public.autopilot_lock_address(p_address_hash);
  else
    for pass in 1..2 loop
      select array_agg(s.id order by s.id), array_agg(s.card_id order by s.id)
        into v_ids, v_cards
        from public.sessions s
         where s.user_id = p_user_id
           and (public.autopilot_address_hash(p_user_id, public.autopilot_rep_email(s)) = p_address_hash
                or public.autopilot_address_hash(p_user_id, s.prospect_submitted_email) = p_address_hash
                or exists (select 1 from public.autopilot_sends a
                            where a.session_id = s.id and a.to_hash = p_address_hash));

      if pass = 1 then
        v_locked_ids := v_ids;
        v_locked_cards := v_cards;
        -- Lock every card before any lead, then the address both reads protect.
        for v_id in
          select distinct card_id from unnest(v_cards) as card(card_id)
           where card_id is not null order by card_id
        loop
          perform public.lock_card(v_id);
        end loop;
        for v_id in select id from unnest(v_ids) as lead(id) order by id loop
          perform public.lock_session(v_id);
        end loop;
        perform public.autopilot_lock_address(p_address_hash);
      elsif v_ids is distinct from v_locked_ids then
        raise exception 'opt_out_leads_changed' using errcode = '40001';
      elsif v_cards is distinct from v_locked_cards then
        raise exception 'session_card_changed' using errcode = '40001';
      end if;
    end loop;
  end if;

  if not exists (select 1 from auth.users where id = p_user_id) then return false; end if;
  insert into public.do_not_contact(user_id, address_hash, reason)
  values (p_user_id, p_address_hash, 'opted_out')
  on conflict (user_id, address_hash) do update set reason = 'opted_out';
  if p_address_only then return true; end if;
  -- 'dropped' is the app's opt-out: it also closes the by-hand follow-up.
  update public.sessions set followup_outcome = 'dropped'
   where id = any(v_ids) and followup_outcome is distinct from 'dropped';
  -- Sends the trigger cannot reach, for example on a voided lead.
  update public.autopilot_sends
     set state = 'stopped', reason = 'opted_out', send_now_version = null, version = version + 1
   where user_id = p_user_id and to_hash = p_address_hash and
         (state in ('planned', 'held', 'failed') or (state = 'sending' and dispatched_at is null));
  return true;
end $fn$;

-- A reply, an opt-out, a send by hand, a removal request or a voided lead ends what is waiting. A
-- change to what the message is written from asks for the plan to be made again. Runs inside the
-- session write, whose caller already holds the locks.
create function public.autopilot_on_session_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if new.erasure_requested_at is not null or new.status <> 'active' then
    perform public.autopilot_stop(new.id, 'removed');
  elsif new.followup_outcome = 'dropped' then
    perform public.autopilot_note(new.id, 'opted_out');
    perform public.autopilot_stop(new.id, 'opted_out');
  elsif new.followup_outcome = 'replied' then
    perform public.autopilot_note(new.id, 'replied');
    perform public.autopilot_stop(new.id, 'replied');
  elsif new.followup_outcome is not null then
    perform public.autopilot_stop(new.id, 'met_in_person');
  else
    if new.followup_sent_at is not null and old.followup_sent_at is null then
      update public.autopilot_sends
         set state = 'stopped', reason = 'sent_by_hand', send_now_version = null, version = version + 1
       where session_id = new.id and kind = 'first' and
             (state in ('planned', 'held', 'failed') or (state = 'sending' and dispatched_at is null));
    end if;
    if new.followup_sent_at is null and new.details_revision > 0
       and (new.details_revision, new.enrichment_status, new.rep_pitch, new.pitch_approved_revision,
            new.prospect_submitted_email, new.prospect_consent_at)
           is distinct from
           (old.details_revision, old.enrichment_status, old.rep_pitch, old.pitch_approved_revision,
            old.prospect_submitted_email, old.prospect_consent_at)
       and exists (select 1 from public.autopilot_settings where user_id = new.user_id and enabled)
    then
      -- A minute later: people save, then correct.
      perform public.autopilot_queue_plan(new.id, new.user_id, 'first', now() + interval '1 minute');
    end if;
  end if;
  return null;
end $fn$;
create trigger sessions_autopilot
  after update of erasure_requested_at, status, followup_outcome, followup_sent_at, details_revision,
    enrichment_status, rep_pitch, pitch_approved_revision, prospect_submitted_email, prospect_consent_at
  on public.sessions
  for each row execute function public.autopilot_on_session_change();

create function public.autopilot_on_booking()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.autopilot_note(new.session_id, 'booked');
  perform public.autopilot_stop(new.session_id, 'booked');
  return null;
end $fn$;
create trigger bookings_autopilot
  after insert or update of status, session_id on public.bookings
  for each row
  when (new.session_id is not null and new.status in ('confirmed', 'rescheduled'))
  execute function public.autopilot_on_booking();

-- They asked the rep to get in touch: that is an answer, and the rep's to deal with.
create function public.autopilot_on_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  perform public.autopilot_note(new.session_id, 'replied');
  perform public.autopilot_stop(new.session_id, 'replied');
  return null;
end $fn$;
create trigger prospect_requests_autopilot
  after insert on public.prospect_requests
  for each row execute function public.autopilot_on_request();

-- ------------------------------------------------------------------ grants

revoke execute on function
  public.autopilot_rep_email(public.sessions),
  public.autopilot_address_hash(uuid, text),
  public.autopilot_lock_address(text),
  public.autopilot_queue_plan(uuid, uuid, text, timestamptz),
  public.autopilot_stop(uuid, text, uuid),
  public.autopilot_note(uuid, text),
  public.autopilot_on_session_change(),
  public.autopilot_on_booking(),
  public.autopilot_on_request(),
  public.autopilot_queue_sender_check()
  from public, anon, authenticated;
revoke execute on function
  public.autopilot_facts(uuid, uuid, text),
  public.autopilot_plan_facts(uuid, uuid, text),
  public.autopilot_correct_address(uuid, uuid, text, integer, text, text),
  public.autopilot_save_plan(uuid, uuid, text, integer, integer, text, text, timestamptz, text, text,
    text, text, boolean, boolean),
  public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text),
  public.autopilot_finish(uuid, uuid, uuid, text, text),
  public.autopilot_recover_stale(),
  public.autopilot_rep_action(uuid, uuid, text, text, integer, text, text, text),
  public.autopilot_replan(uuid, text[]),
  public.autopilot_save_settings(uuid, boolean, integer, boolean),
  public.autopilot_set_due(uuid, timestamptz),
  public.autopilot_record_signal(uuid, uuid, text, text, integer),
  public.autopilot_opt_out(uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function
  public.autopilot_address_hash(uuid, text),
  public.autopilot_facts(uuid, uuid, text),
  public.autopilot_plan_facts(uuid, uuid, text),
  public.autopilot_correct_address(uuid, uuid, text, integer, text, text),
  public.autopilot_save_plan(uuid, uuid, text, integer, integer, text, text, timestamptz, text, text,
    text, text, boolean, boolean),
  public.autopilot_claim_send(uuid, uuid, integer, integer, text, uuid, text, uuid, boolean, text),
  public.autopilot_finish(uuid, uuid, uuid, text, text),
  public.autopilot_recover_stale(),
  public.autopilot_rep_action(uuid, uuid, text, text, integer, text, text, text),
  public.autopilot_replan(uuid, text[]),
  public.autopilot_save_settings(uuid, boolean, integer, boolean),
  public.autopilot_set_due(uuid, timestamptz),
  public.autopilot_record_signal(uuid, uuid, text, text, integer),
  public.autopilot_opt_out(uuid, text, boolean)
  to service_role;
