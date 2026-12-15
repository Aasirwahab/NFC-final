set local lock_timeout = '5s';

-- Accept E.164 message recipients while preserving the existing call and UK mobile formats.
alter table public.prospect_requests
  drop constraint prospect_requests_contact_format,
  add constraint prospect_requests_contact_format check (
    case
      when channel = 'email'
        then contact_value = lower(contact_value)
          and contact_value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      when channel = 'call' then contact_value ~ '^\+?[0-9]{7,15}$'
      when contact_value like '+44%' then contact_value ~ '^\+447[1-57-9][0-9]{8}$'
      else contact_value ~ '^\+[1-9][0-9]{6,14}$'
    end
  ) not valid;
