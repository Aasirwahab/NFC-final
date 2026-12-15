-- BEGIN ROLLBACK
-- drop function if exists public.record_staff_alert(text, text, jsonb);
-- drop table if exists public.staff_alerts;
-- END ROLLBACK
--
-- System alerts for the operator console. Vendor and system failures inform the
-- developer, never the rep or the prospect: lib/alert.ts records each one here and
-- /ops shows the unresolved ones. One row per (event, reason_key); a repeat bumps
-- `count` and `last_seen` instead of adding a row. Server/service role only: RLS on,
-- no policy, no grant to the API roles. `details` must carry no secrets (the writer
-- in lib/alert.ts strips them; nothing here trusts that).

create table public.staff_alerts (
  id          bigserial primary key,
  event       text not null check (char_length(event) between 1 and 64),
  reason_key  text not null default '' check (char_length(reason_key) <= 120),
  details     jsonb not null default '{}'::jsonb,
  count       integer not null default 1 check (count >= 1),
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text check (resolved_by is null or char_length(resolved_by) <= 254),
  unique (event, reason_key)
);
create index staff_alerts_open on public.staff_alerts(last_seen desc) where resolved_at is null;

alter table public.staff_alerts enable row level security;
revoke all on public.staff_alerts from anon, authenticated;
revoke all on sequence public.staff_alerts_id_seq from anon, authenticated;

-- Atomic record-or-increment. A repeat of a resolved alert reopens it as a fresh one
-- (count back to 1), so "resolved" means "fixed until it happens again".
create or replace function public.record_staff_alert(p_event text, p_key text, p_details jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $fn$
  insert into public.staff_alerts as a (event, reason_key, details)
  values (p_event, coalesce(p_key, ''), coalesce(p_details, '{}'::jsonb))
  on conflict (event, reason_key) do update
    set details     = excluded.details,
        last_seen   = now(),
        count       = case when a.resolved_at is null then a.count + 1 else 1 end,
        first_seen  = case when a.resolved_at is null then a.first_seen else now() end,
        resolved_at = null,
        resolved_by = null;
$fn$;
revoke all on function public.record_staff_alert(text, text, jsonb) from public, anon, authenticated;
