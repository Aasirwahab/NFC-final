set local lock_timeout = '5s';

-- Scan existing rows under SHARE UPDATE EXCLUSIVE, after the exclusive DDL commits.
alter table public.sessions validate constraint sessions_prospect_visit_token_hash_check;
alter table public.prospect_requests validate constraint prospect_requests_contact_format;
