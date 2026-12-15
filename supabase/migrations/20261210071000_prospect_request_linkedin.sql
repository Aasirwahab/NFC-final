-- BEGIN ROLLBACK
-- delete from public.prospect_requests where channel = 'linkedin';
-- alter table public.prospect_requests drop constraint prospect_requests_channel_check;
-- alter table public.prospect_requests add constraint prospect_requests_channel_check
--   check (channel in ('call', 'text', 'whatsapp', 'email'));
-- alter table public.prospect_requests drop constraint prospect_requests_contact_format;
-- alter table public.prospect_requests add constraint prospect_requests_contact_format check (
--   case
--     when channel = 'email'
--       then contact_value = lower(contact_value)
--         and contact_value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
--     when channel = 'call' then contact_value ~ '^\+?[0-9]{7,15}$'
--     when contact_value like '+44%' then contact_value ~ '^\+447[1-57-9][0-9]{8}$'
--     else contact_value ~ '^\+[1-9][0-9]{6,14}$'
--   end
-- );
-- END ROLLBACK

set local lock_timeout = '5s';

-- A prospect can ask to be reached on LinkedIn. The contact is the canonical profile link.
-- replace_prospect_request needs no change: it passes the channel through and every guard
-- (erasure, lock, closed, given) sits before the insert.
alter table public.prospect_requests
  drop constraint prospect_requests_channel_check,
  add constraint prospect_requests_channel_check
    check (channel in ('linkedin', 'call', 'text', 'whatsapp', 'email')) not valid,
  drop constraint prospect_requests_contact_format,
  add constraint prospect_requests_contact_format check (
    case
      when channel = 'email'
        then contact_value = lower(contact_value)
          and contact_value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      when channel = 'linkedin'
        then contact_value ~ '^https://www\.linkedin\.com/in/[^/?#[:space:]]+$'
      when channel = 'call' then contact_value ~ '^\+?[0-9]{7,15}$'
      when contact_value like '+44%' then contact_value ~ '^\+447[1-57-9][0-9]{8}$'
      else contact_value ~ '^\+[1-9][0-9]{6,14}$'
    end
  ) not valid;

alter table public.prospect_requests
  validate constraint prospect_requests_channel_check,
  validate constraint prospect_requests_contact_format;
