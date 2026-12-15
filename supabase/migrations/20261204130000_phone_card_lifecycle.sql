-- First binding takes the same card row lock as closing or retiring it.
-- Check the wall clock after acquiring the lock so a queued scan cannot bind late.
create or replace function public.sessions_guard_screen_qr()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_issued_at timestamptz;
begin
  select screen_issued_at into v_issued_at from public.cards where id = new.card_id for update;
  if v_issued_at is not null then
    if v_issued_at + interval '5 minutes' <= clock_timestamp() then
      raise exception 'screen_qr_expired' using errcode = 'P0001';
    end if;
    if current_user in ('anon', 'authenticated')
       or new.registered_by is distinct from 'prospect_tap' then
      raise exception 'screen_qr_not_scanned' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $fn$;
revoke execute on function public.sessions_guard_screen_qr() from public, anon, authenticated;
grant execute on function public.sessions_guard_screen_qr() to service_role;

create or replace function public.issue_screen_card(p_user_id uuid, p_code text)
returns table(code text, screen_issued_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  perform pg_advisory_xact_lock(hashtextextended('screen_qr:' || p_user_id::text, 0));
  if (select count(*) from public.screen_card_codes c where c.user_id = p_user_id
      and c.issued_at >= clock_timestamp() - interval '1 hour') >= 30 then
    return;
  end if;

  -- A scan that won the row lock already changed the status to assigned.
  update public.cards as c set status = 'voided'
    where c.user_id = p_user_id and c.screen_issued_at is not null and c.status = 'available';

  return query insert into public.cards as c(user_id, code, screen_issued_at)
    values (p_user_id, p_code, clock_timestamp()) returning c.code, c.screen_issued_at;
end $fn$;
revoke execute on function public.issue_screen_card(uuid, text) from public, anon, authenticated;
grant execute on function public.issue_screen_card(uuid, text) to service_role;
