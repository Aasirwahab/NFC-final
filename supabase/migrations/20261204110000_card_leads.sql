-- T-030: details shared from a card's public portfolio, where there is no prospect
-- session to attach them to (a card not yet registered, a session with no details,
-- or a written-but-unverified sticker). One row per card and email address.
--
-- Rollback: restore ops_reassign_card from 20261009090000_ops_console.sql, remove
-- the save_card_lead function and its queued jobs, drop jobs.lead_id, then drop card_leads.
--
-- A lead from an unverified sticker is stored for the card's owner and claims
-- nothing: no session, no tap, no card status change. `card_unverified` records
-- that the sticker had not been checked when the details arrived.
-- Application access is the service role only (as every public route does); no
-- API role holds any grant, so RLS has no policy to evaluate.

create table public.card_leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id uuid not null references public.cards(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  email text not null check (
    length(email) <= 254 and email = lower(email)
    and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  phone text check (phone is null or phone ~ '^\+?[0-9]{7,15}$'),
  company text check (company is null or length(company) <= 100),
  note text check (note is null or length(note) <= 300),
  card_unverified boolean not null default false,
  consent_version text not null,
  consent_at timestamptz not null default now(),
  notified_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index card_leads_one_per_email on public.card_leads(card_id, email);
create index card_leads_owner on public.card_leads(user_id, created_at desc);

alter table public.card_leads enable row level security;
revoke all on public.card_leads from public, anon, authenticated;
grant all on public.card_leads to service_role;

-- The queue stores only the lead ID. Deleting a lead also removes its job and checkpoints.
alter table public.jobs
  add column lead_id uuid references public.card_leads(id) on delete cascade;
create index jobs_lead_id on public.jobs(lead_id);

create function public.save_card_lead(
  p_card_id uuid,
  p_expected_owner uuid,
  p_name text,
  p_email text,
  p_phone text,
  p_company text,
  p_note text,
  p_card_unverified boolean,
  p_consent_version text,
  p_notify boolean
) returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_owner uuid;
  v_lead_id uuid;
begin
  -- Serialize with ops_reassign_card before checking the owner resolved by the route.
  select user_id into v_owner from public.cards where id = p_card_id for update;
  if not found or v_owner is distinct from p_expected_owner then
    raise exception 'card_owner_changed' using errcode = 'P0001';
  end if;

  insert into public.card_leads (
    user_id, card_id, name, email, phone, company, note, card_unverified, consent_version
  ) values (
    v_owner, p_card_id, p_name, p_email, p_phone, p_company, p_note, p_card_unverified,
    p_consent_version
  )
  on conflict (card_id, email) do nothing
  returning id into v_lead_id;

  if v_lead_id is not null and p_notify then
    insert into public.jobs (type, user_id, lead_id)
    values ('notify_card_lead', v_owner, v_lead_id);
  end if;
  return v_lead_id is not null;
end $fn$;

revoke execute on function public.save_card_lead(uuid, uuid, text, text, text, text, text, boolean, text, boolean)
  from public, anon, authenticated;
grant execute on function public.save_card_lead(uuid, uuid, text, text, text, text, text, boolean, text, boolean)
  to service_role;

-- Keep the existing service-only ops RPC, now also protecting portfolio leads.
create or replace function public.ops_reassign_card(p_code text, p_new_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_card public.cards;
begin
  select * into v_card from public.cards where code = p_code for update;
  if not found then
    raise exception 'card_not_found' using errcode = 'P0002';
  end if;
  if v_card.status <> 'available'
     or exists (select 1 from public.sessions where card_id = v_card.id)
     or exists (select 1 from public.card_leads where card_id = v_card.id) then
    raise exception 'card_in_use' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users where id = p_new_user_id) then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  update public.cards set user_id = p_new_user_id, batch_id = null where id = v_card.id;
end $fn$;

-- Restated so the grant cannot drift: only the server (service role) may reassign.
revoke execute on function public.ops_reassign_card(text, uuid) from public, anon, authenticated;
grant execute on function public.ops_reassign_card(text, uuid) to service_role;
