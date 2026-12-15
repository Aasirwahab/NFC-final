-- T-058: a "call me" request may carry any phone number the app accepts (7-15 digits,
-- optional leading +, as normalisePhone stores it), not only a UK mobile. The original
-- check (20261114110000) rejected those with 23514, which the API surfaced as 503.
-- Text and WhatsApp stay UK-mobile only; email is unchanged.
--
-- Rollback (only valid while no 'call' row holds a non-UK-mobile number):
-- alter table public.prospect_requests drop constraint prospect_requests_contact_format;
-- alter table public.prospect_requests add constraint prospect_requests_contact_format check (case
--   when channel = 'email'
--     then contact_value = lower(contact_value) and contact_value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
--   else contact_value ~ '^\+447[1-57-9][0-9]{8}$' end);

do $$
declare
  v_name text;
begin
  -- The original check is unnamed, so find it by what it checks.
  for v_name in
    select conname from pg_constraint
    where conrelid = 'public.prospect_requests'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%contact_value%447%'
  loop
    execute format('alter table public.prospect_requests drop constraint %I', v_name);
  end loop;
end
$$;

alter table public.prospect_requests add constraint prospect_requests_contact_format check (
  case
    when channel = 'email'
      then contact_value = lower(contact_value)
        and contact_value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    when channel = 'call' then contact_value ~ '^\+?[0-9]{7,15}$'
    else contact_value ~ '^\+447[1-57-9][0-9]{8}$'
  end
);
