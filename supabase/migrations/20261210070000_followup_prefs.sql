-- BEGIN ROLLBACK
-- alter table public.profiles drop constraint profiles_followup_prefs_check;
-- alter table public.profiles drop column followup_prefs;
-- drop function public.followup_prefs_valid(jsonb);
-- END ROLLBACK

set local lock_timeout = '5s';

-- How the rep likes to follow up: { v: 1, channels: [up to 3, ordered], phone_off: boolean }.
-- Null means the app defaults (linkedin, whatsapp, email; Phone off).
-- 'text' stays valid here for old data but is not offered to reps. Expand-only: old code ignores it.
-- Pure shape check, written as a function because a CHECK cannot hold a subquery.
create function public.followup_prefs_valid(p jsonb)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $fn$
  select case
    when p is null then true
    when jsonb_typeof(p) <> 'object' then false
    when (select array_agg(k order by k) from jsonb_object_keys(p) k)
         is distinct from array['channels', 'phone_off', 'v'] then false
    when p -> 'v' <> '1'::jsonb then false
    when jsonb_typeof(p -> 'phone_off') <> 'boolean' then false
    when jsonb_typeof(p -> 'channels') <> 'array' then false
    when jsonb_array_length(p -> 'channels') > 3 then false
    else not exists (
           select 1 from jsonb_array_elements(p -> 'channels') e
            where jsonb_typeof(e) <> 'string'
               or (e #>> '{}') not in ('linkedin', 'whatsapp', 'email', 'text', 'call')
         )
         and (select count(distinct e) = jsonb_array_length(p -> 'channels')
                from jsonb_array_elements(p -> 'channels') e)
  end
$fn$;

alter table public.profiles add column followup_prefs jsonb;
alter table public.profiles
  add constraint profiles_followup_prefs_check check (public.followup_prefs_valid(followup_prefs));
