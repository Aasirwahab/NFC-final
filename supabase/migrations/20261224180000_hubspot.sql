-- BEGIN ROLLBACK (disable CRM first; HubSpot records are unaffected)
-- drop trigger crm_removal on public.sessions;
-- drop trigger crm_withdrawal on public.prospect_requests;
-- drop function public.crm_forget(), public.crm_save_details(uuid,uuid,text,text);
-- drop function public.crm_summary(uuid,uuid), public.crm_stage(uuid,uuid), public.crm_retry(uuid,uuid);
-- drop function public.crm_progress(uuid,text,uuid,text,jsonb), public.crm_fence(uuid,text,uuid);
-- drop function public.crm_disconnect(uuid,uuid), public.crm_connect(uuid,text,text,text);
-- drop function public.crm_consume_state(uuid,text);
-- drop function public.crm_facts(uuid,uuid,timestamptz,boolean), public.crm_version(jsonb), public.crm_withdrawn(uuid);
-- delete from public.jobs where type = 'crm_sync';
-- drop index public.crm_dead_versions, public.crm_stage_sessions;
-- drop table public.crm_exported, public.crm_sync, public.crm_connections, public.crm_oauth;
-- alter table public.prospect_requests drop column crm_request_order;
-- END ROLLBACK

-- Cron stages work only with the feature enabled and a usable provider. Jobs
-- hold IDs only. Versions hash exported fields, excluding private data.
-- Lock order: existing card/session locks, session row, connection, sync row,
-- job. OAuth and disconnect never lock a session. No lock spans an HTTP call.
-- Deletion cascades. Withdrawal and pending removal must scrub IDs even
-- during switch-off.
set local lock_timeout = '5s';

create table public.crm_oauth (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nonce text not null,
  expires_at timestamptz not null,
  consumed boolean not null default false
);

create table public.crm_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  generation uuid not null default gen_random_uuid(),
  provider text not null default 'hubspot' check (provider = 'hubspot'),
  account_id text not null,
  token_cipher text not null check (token_cipher like 'v1.%'),
  status text not null default 'connected' check (status in ('connected', 'reconnect')),
  connected_at timestamptz not null default clock_timestamp(),
  refresh_until timestamptz,
  last_staged_at timestamptz
);

create table public.crm_sync (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  user_id uuid not null references public.crm_connections(user_id) on delete cascade,
  earlier boolean not null default false,
  job_title text check (char_length(job_title) <= 120),
  next_step text check (char_length(next_step) <= 500),
  contact_id text,
  -- Address digest kept only while the result of a contact POST is unknown.
  contact_attempt text,
  -- Keyed by encounter. A marker is committed before sending a note POST.
  notes jsonb not null default '{}',
  settled_version text,
  reason text check (reason in ('refused', 'note_uncertain', 'record_changed', 'no_answer')),
  retry_version text,
  retry_started_at timestamptz,
  failures integer not null default 0,
  sent boolean not null default false
);

create index crm_sync_rep on public.crm_sync(user_id);
create index crm_dead_versions on public.jobs(session_id, (payload->>'version'))
  where type = 'crm_sync' and status = 'dead';
create index crm_stage_sessions on public.sessions(user_id, id)
  where status = 'active' and details_completed_at is not null and erasure_requested_at is null;

-- created_at uses the transaction clock, even if the transaction takes the
-- session lock later. Sequence new requests in insertion order. Add the
-- default separately so existing request rows do not need a rewrite.
create sequence public.crm_request_order;
alter table public.prospect_requests add column crm_request_order bigint;
alter table public.prospect_requests alter column crm_request_order
  set default nextval('public.crm_request_order');
alter sequence public.crm_request_order owned by public.prospect_requests.crm_request_order;
revoke all on sequence public.crm_request_order from public, anon, authenticated;
grant usage on sequence public.crm_request_order to service_role;

create function public.crm_withdrawn(p_session_id uuid)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select r.status = 'withdrawn' from public.prospect_requests r
    where r.session_id = p_session_id
    order by r.crm_request_order desc nulls last, r.created_at desc, (r.status = 'withdrawn') limit 1
  ), false);
$$;
-- A deletion notice still needs to be accurate after disconnecting. This
-- flag stores no HubSpot IDs and cascades with the lead.
create table public.crm_exported (
  session_id uuid primary key references public.sessions(id) on delete cascade
);
alter table public.crm_exported enable row level security;
alter table public.crm_oauth enable row level security;
alter table public.crm_connections enable row level security;
alter table public.crm_sync enable row level security;
revoke all on public.crm_oauth, public.crm_connections, public.crm_sync, public.crm_exported
  from public, anon, authenticated;
grant select, insert, update, delete on public.crm_oauth, public.crm_connections, public.crm_sync to service_role;
grant select, insert on public.crm_exported to service_role;

create function public.crm_consume_state(p_user_id uuid, p_nonce text)
returns boolean language sql set search_path = public, pg_temp as $$
  with used as (
    update public.crm_oauth set consumed = true
    where user_id = p_user_id and nonce = p_nonce and not consumed
      and expires_at > clock_timestamp()
    returning 1
  ) select exists (select 1 from used);
$$;

create function public.crm_connect(p_user_id uuid, p_nonce text, p_account_id text, p_cipher text)
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  previous public.crm_connections;
begin
  perform pg_advisory_xact_lock(hashtextextended('crm-oauth:' || p_user_id::text, 0));
  delete from public.crm_oauth where user_id = p_user_id and nonce = p_nonce
    and consumed and expires_at > clock_timestamp();
  if not found then return false; end if;
  select * into previous from public.crm_connections where user_id = p_user_id for update;
  if previous.user_id is not null and previous.account_id <> p_account_id then
    delete from public.crm_sync where user_id = p_user_id;
  end if;
  insert into public.crm_connections (user_id, account_id, token_cipher)
    values (p_user_id, p_account_id, p_cipher)
  on conflict (user_id) do update set generation = gen_random_uuid(),
    account_id = excluded.account_id, token_cipher = excluded.token_cipher,
    status = 'connected', refresh_until = null,
    connected_at = case when previous.account_id = excluded.account_id
      then previous.connected_at else excluded.connected_at end;
  delete from public.jobs where user_id = p_user_id and type = 'crm_sync'
    and (status <> 'dead' or previous.account_id is distinct from p_account_id);
  return true;
end $$;

create function public.crm_disconnect(p_user_id uuid, p_generation uuid)
returns public.crm_connections language plpgsql set search_path = public, pg_temp as $$
declare
  removed public.crm_connections;
begin
  perform pg_advisory_xact_lock(hashtextextended('crm-oauth:' || p_user_id::text, 0));
  select * into removed from public.crm_connections where user_id = p_user_id
    and generation = p_generation for update;
  if not found then return null; end if;
  delete from public.crm_oauth where user_id = p_user_id;
  delete from public.crm_connections where user_id = p_user_id;
  delete from public.jobs where user_id = p_user_id and type = 'crm_sync';
  return removed;
end $$;

-- The capture consent markers describe the actual saved email. Finder results
-- are absent, as are the private title, AI plan and freeform conversation.
create function public.crm_facts(p_user_id uuid, p_session_id uuid, p_since timestamptz, p_earlier boolean)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'email', (select address from (
      values (1, case when s.capture_email_reviewed or s.capture_email_shared_at is not null
        then lower(btrim(s.prospect_email)) end),
        (2, case when s.prospect_consent_at is not null then lower(btrim(s.prospect_submitted_email)) end)
      ) a(priority, address)
      where length(address) <= 254 and address ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      order by priority limit 1),
    'name', coalesce(btrim(s.prospect_name), ''), 'company', s.prospect_company,
    'phone', coalesce(nullif(btrim(s.prospect_phone), ''),
      case when s.prospect_consent_at is not null then s.prospect_submitted_phone end),
    'title', x.job_title, 'nextStep', x.next_step,
    'status', case
      when s.followup_outcome = 'dropped' then 'stopped'
      when exists (select 1 from public.bookings b where b.session_id = s.id
        and b.status in ('confirmed','rescheduled')) then 'booked'
      when s.followup_outcome = 'replied' or exists (select 1 from public.prospect_requests r
        where r.session_id = s.id and r.status in ('open','done')) then 'replied'
      when exists (select 1 from public.autopilot_sends a
        where a.session_id = s.id and a.user_id = s.user_id and a.state = 'stopped'
          and a.reason in ('rep','opted_out','bounced')) then 'stopped'
      when s.followup_sent_at is not null or exists (select 1 from public.autopilot_sends a
        where a.session_id = s.id and a.user_id = s.user_id and a.state = 'sent') then 'sent'
      when exists (select 1 from public.autopilot_sends a
        where a.session_id = s.id and a.user_id = s.user_id and a.state = 'stopped') then 'stopped'
      else 'waiting' end,
    'meetings', meetings.items
  )
  from public.sessions s
  left join public.crm_sync x on x.session_id = s.id and x.user_id = s.user_id
  cross join lateral (
    select jsonb_agg(jsonb_build_object('id', m.id, 'date', m.met_at, 'event', e.name,
      'topics', m.topics) order by m.met_at, m.id) as items
    from (
      select s.id, s.registered_at met_at, s.event_id,
        to_jsonb(coalesce((
          select j.original_topics from public.joined_lead_captures j
           where j.session_id = s.id and j.original_topics is not null
        ), s.problems)) topics
      union all
      select j.source_id, j.captured_at, j.event_id, j.details->'problems'
      from public.joined_lead_captures j where j.session_id = s.id
    ) m left join public.events e on e.id = m.event_id and e.user_id = s.user_id
    where p_earlier or m.met_at >= p_since
  ) meetings
  where s.id = p_session_id and s.user_id = p_user_id and s.status = 'active'
    and s.erasure_requested_at is null and s.details_completed_at is not null
    -- A scanned LinkedIn is a real person before anyone types their name.
    and coalesce(nullif(btrim(s.prospect_name), ''), nullif(btrim(s.linkedin_url), '')) is not null
    and meetings.items is not null
    and not public.crm_withdrawn(s.id);
$$;

create function public.crm_version(p_facts jsonb)
returns text language sql immutable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(p_facts::text, 'UTF8')), 'hex');
$$;

-- p_user_id is set only by the explicit earlier-people action.
create function public.crm_stage(p_user_id uuid default null, p_generation uuid default null)
returns integer language plpgsql set search_path = public, pg_temp as $$
declare
  candidate record;
  connection public.crm_connections;
  sync public.crm_sync;
  facts jsonb;
  version text;
  queue_job boolean;
  staged integer := 0;
  stage_time timestamptz := clock_timestamp();
begin
  for candidate in
    with ranked as (
      select eligible.id, c.user_id, c.generation, c.last_staged_at,
        row_number() over (partition by c.user_id order by eligible.id) as position
      from public.crm_connections c
      cross join lateral (
        select s.id
        from public.sessions s left join public.crm_sync x on x.session_id = s.id
        cross join lateral (
          -- Evaluate the facts once per candidate.
          select public.crm_facts(s.user_id,s.id,c.connected_at,
            p_user_id is not null or coalesce(x.earlier,false)) as data offset 0
        ) f
        cross join lateral (select public.crm_version(f.data) as version) v
        where s.user_id = c.user_id and s.status = 'active'
          and s.details_completed_at is not null and s.erasure_requested_at is null
          and f.data is not null
          and case when p_user_id is not null then
            not coalesce(x.earlier,false)
            and (s.registered_at < c.connected_at or exists (
              select 1 from public.joined_lead_captures j where j.session_id = s.id
                and j.captured_at < c.connected_at))
          else f.data->>'email' is not null
            and x.settled_version is distinct from v.version
            and not exists (
              select 1 from public.jobs j where j.session_id = s.id and j.type = 'crm_sync'
                and j.status in ('queued','running')
            ) and not exists (
              select 1 from public.jobs j where j.session_id = s.id and j.type = 'crm_sync'
                and j.status = 'dead' and j.payload->>'version' = v.version
            ) end
        order by s.id
        -- One rep can use at most the global limit, even with a large backlog.
        limit (case when p_user_id is null then 40 end)
      ) eligible
      where c.status = 'connected'
        and (p_user_id is null or (c.user_id = p_user_id and c.generation = p_generation))
    )
    select r.id, r.user_id, r.generation
    from ranked r join public.sessions s on s.id = r.id
    order by r.position, r.last_staged_at nulls first, r.user_id
    limit (case when p_user_id is null then 40 end)
    for no key update of s skip locked
  loop
    select * into connection from public.crm_connections where user_id = candidate.user_id
      and generation = candidate.generation and status = 'connected' for update skip locked;
    if not found then continue; end if;
    select * into sync from public.crm_sync where session_id = candidate.id;
    facts := public.crm_facts(candidate.user_id, candidate.id, connection.connected_at,
      p_user_id is not null or coalesce(sync.earlier,false));
    if facts is null then continue; end if;
    version := public.crm_version(facts);
    queue_job := facts->>'email' is not null and sync.settled_version is distinct from version
      and not exists (select 1 from public.jobs j where j.session_id = candidate.id
        and j.type = 'crm_sync' and j.status = 'dead' and j.payload->>'version' = version);
    if p_user_id is null and not queue_job then continue; end if;
    insert into public.crm_sync (session_id, user_id, earlier)
      values (candidate.id, candidate.user_id, p_user_id is not null)
      on conflict (session_id) do update set earlier = true where p_user_id is not null;
    if queue_job then
      insert into public.jobs (type, session_id, user_id, payload)
      values ('crm_sync', candidate.id, candidate.user_id,
        jsonb_build_object('generation',connection.generation,'version',version))
      on conflict (session_id,type) where status in ('queued','running') do nothing;
      if not found and p_user_id is null then continue; end if;
    end if;
    update public.crm_connections set last_staged_at = stage_time
      where user_id = candidate.user_id and last_staged_at is distinct from stage_time;
    staged := staged + 1;
  end loop;
  return staged;
end $$;

create function public.crm_fence(p_job_id uuid, p_worker text, p_generation uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('facts', f.data, 'version', public.crm_version(f.data),
    'state', to_jsonb(x), 'account', c.account_id, 'cipher', c.token_cipher)
    from public.jobs j
    join public.crm_connections c on c.user_id = j.user_id
    join public.crm_sync x on x.session_id = j.session_id and x.user_id = c.user_id
    cross join lateral (select public.crm_facts(c.user_id,x.session_id,c.connected_at,x.earlier) as data) f
    where j.id = p_job_id and j.locked_by = p_worker and j.status = 'running' and j.type = 'crm_sync'
      and c.generation = p_generation and j.payload->>'generation' = c.generation::text
      and c.status = 'connected' and f.data->>'email' is not null
      and not exists (select 1 from public.jobs dead where dead.session_id = j.session_id
        and dead.type = 'crm_sync' and dead.status = 'dead'
        and dead.payload->>'version' = public.crm_version(f.data));
$$;

create function public.crm_progress(p_job_id uuid,p_worker text,p_generation uuid,p_version text,p_change jsonb)
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  work jsonb;
  sid uuid;
begin
  -- A receipt may be recorded only while the parent still exists.
  select s.id into sid from public.sessions s join public.jobs j on j.session_id = s.id
  where j.id = p_job_id and s.user_id = j.user_id for key share of s;
  if not found then return false; end if;
  perform 1 from public.crm_connections c join public.jobs j on j.user_id = c.user_id
    where j.id = p_job_id and c.generation = p_generation for update of c;
  if not found then return false; end if;
  -- Receipts can outlive the email that was eligible at dispatch.
  perform 1 from public.jobs j join public.crm_connections c on c.user_id = j.user_id
    where j.id = p_job_id and j.status = 'running' and j.locked_by = p_worker
      and j.type = 'crm_sync' and c.status = 'connected' and c.generation = p_generation
      and j.payload->>'generation' = c.generation::text
      for update of j;
  if not found then return false; end if;
  if p_version is not null then
    work := public.crm_fence(p_job_id,p_worker,p_generation);
    if work is null or p_version <> work->>'version' then return false; end if;
  end if;
  if p_change ? 'started' then
    -- The worker may pick up edits that landed after the job was queued.
    update public.jobs set payload = payload || jsonb_build_object('version', p_version)
      where id = p_job_id and locked_by = p_worker and status = 'running';
    return found;
  end if;
  update public.crm_sync set
    contact_id = coalesce(p_change->>'contact', contact_id),
    contact_attempt = case when p_change ? 'contact' then null
      when p_change ? 'contact_attempt' then p_change->>'contact_attempt' else contact_attempt end,
    notes = notes || coalesce(p_change->'notes', '{}'),
    settled_version = case when p_change ? 'settle' then p_version else settled_version end,
    reason = case when p_change ? 'reason' then p_change->>'reason'
      when p_change ? 'retry' and retry_version is distinct from p_version then null else reason end,
    sent = sent or coalesce((p_change->>'sent')::boolean,false),
    retry_version = case when p_change ? 'settle' then null
      when p_change ? 'retry' then p_version else retry_version end,
    retry_started_at = case when p_change ? 'settle' then null
      when p_change ? 'retry' then (p_change->>'retry')::timestamptz else retry_started_at end,
    failures = case when p_change ? 'settle' then 0
      when p_change ? 'retry' then case when retry_version = p_version then failures + 1 else 1 end
      else failures end
    where session_id = sid;
  if not found then return false; end if;
  if p_change->>'copied' = 'true' then
    insert into public.crm_exported(session_id) values (sid) on conflict do nothing;
  end if;
  return true;
end $$;

create function public.crm_summary(p_user_id uuid, p_session_id uuid default null)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  with connection as (
    select user_id, generation, status, connected_at from public.crm_connections where user_id = p_user_id
  ), leads as (
    select s.id, coalesce(nullif(btrim(s.prospect_name), ''), 'No name yet') as name, coalesce(x.sent,false) as sent, x.job_title, x.next_step,
      case when not coalesce(x.earlier,false) and (s.registered_at < c.connected_at or exists (
        select 1 from public.joined_lead_captures j where j.session_id = s.id
           and j.captured_at < c.connected_at))
        then f.data is not null or public.crm_facts(c.user_id,s.id,c.connected_at,true) is not null
        else false end as earlier,
      case
        when f.data is null then null
        when f.data->>'email' is null then 'email'
        when c.status = 'reconnect' and x.settled_version is distinct from public.crm_version(f.data) then 'reconnect'
        when x.settled_version = public.crm_version(f.data) then coalesce(x.reason,'sent')
        when exists (select 1 from public.jobs j where j.session_id = s.id
          and j.type = 'crm_sync' and j.status = 'dead'
          and j.payload->>'version' = public.crm_version(f.data)) then 'failed'
        when x.retry_version = public.crm_version(f.data) and x.reason = 'note_uncertain' then x.reason
        else 'waiting' end as state
    from connection c join public.sessions s on s.user_id = c.user_id
    left join public.crm_sync x on x.session_id = s.id and x.user_id = s.user_id
    cross join lateral (
      select public.crm_facts(c.user_id,s.id,c.connected_at,coalesce(x.earlier,false)) as data offset 0
    ) f
    where p_session_id is null or s.id = p_session_id
  )
  select jsonb_build_object(
    'connection', (select to_jsonb(c) - 'user_id' - 'connected_at' from connection c),
    'copied', exists (select 1 from public.crm_exported x
      join public.sessions s on s.id = x.session_id
      where s.id = p_session_id and s.user_id = p_user_id),
    'earlier', (select count(*) from leads where earlier),
    'sent', (select count(*) from leads where sent),
    'needsEmail', (select count(*) from leads where state = 'email'),
    'leads', coalesce((select jsonb_agg(to_jsonb(l)) from (
      select * from leads
      where (p_session_id is not null and (state is not null or earlier or sent))
         or (p_session_id is null and state in ('email','refused','record_changed','note_uncertain','no_answer','failed'))
      order by name,id limit 20
    ) l), '[]')
  );
$$;

create function public.crm_save_details(p_user_id uuid,p_session_id uuid,p_title text,p_next_step text)
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  c public.crm_connections;
begin
  perform public.lock_session_tree(p_session_id);
  perform 1 from public.sessions where id = p_session_id and user_id = p_user_id for no key update;
  if not found then return false; end if;
  select * into c from public.crm_connections where user_id = p_user_id and status = 'connected' for update;
  if not found or public.crm_facts(p_user_id,p_session_id,c.connected_at,true) is null then
    return false;
  end if;
  insert into public.crm_sync(session_id,user_id,job_title,next_step)
  values (p_session_id,p_user_id,nullif(btrim(p_title),''),nullif(btrim(p_next_step),''))
  on conflict (session_id) do update set job_title = excluded.job_title,next_step = excluded.next_step;
  return true;
end $$;

create function public.crm_retry(p_user_id uuid,p_session_id uuid)
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  c public.crm_connections;
begin
  perform 1 from public.sessions where id = p_session_id and user_id = p_user_id for no key update;
  if not found then return false; end if;
  select * into c from public.crm_connections where user_id = p_user_id and status = 'connected' for update;
  if not found then return false; end if;
  update public.crm_sync x set settled_version = null, reason = null
    where x.session_id = p_session_id and x.user_id = p_user_id and x.reason = 'no_answer'
      and x.settled_version = public.crm_version(public.crm_facts(p_user_id,p_session_id,c.connected_at,x.earlier));
  return found;
end $$;

create function public.crm_forget()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  sid uuid;
begin
  if tg_table_name = 'sessions' then
    sid := new.id;
  else
    sid := new.session_id;
    if not public.crm_withdrawn(sid) then return new; end if;
  end if;
  delete from public.crm_sync where session_id = sid;
  delete from public.jobs where session_id = sid and type = 'crm_sync';
  return new;
end $$;

create trigger crm_removal after update of erasure_requested_at,status on public.sessions
for each row when ((new.erasure_requested_at is not null and old.erasure_requested_at is null)
  or (new.status = 'voided' and old.status <> 'voided')) execute function public.crm_forget();
create constraint trigger crm_withdrawal after update of status on public.prospect_requests
deferrable initially deferred
for each row when (new.status = 'withdrawn' and old.status <> 'withdrawn') execute function public.crm_forget();

revoke execute on function public.crm_forget(), public.crm_withdrawn(uuid),
  public.crm_save_details(uuid,uuid,text,text), public.crm_retry(uuid,uuid),
  public.crm_summary(uuid,uuid), public.crm_stage(uuid,uuid),
  public.crm_progress(uuid,text,uuid,text,jsonb), public.crm_fence(uuid,text,uuid),
  public.crm_disconnect(uuid,uuid), public.crm_connect(uuid,text,text,text),
  public.crm_consume_state(uuid,text), public.crm_facts(uuid,uuid,timestamptz,boolean),
  public.crm_version(jsonb) from public,anon,authenticated;
grant execute on function public.crm_save_details(uuid,uuid,text,text), public.crm_retry(uuid,uuid),
  public.crm_withdrawn(uuid),
  public.crm_summary(uuid,uuid), public.crm_stage(uuid,uuid),
  public.crm_progress(uuid,text,uuid,text,jsonb), public.crm_fence(uuid,text,uuid),
  public.crm_disconnect(uuid,uuid), public.crm_connect(uuid,text,text,text),
  public.crm_consume_state(uuid,text), public.crm_facts(uuid,uuid,timestamptz,boolean),
  public.crm_version(jsonb) to service_role;
