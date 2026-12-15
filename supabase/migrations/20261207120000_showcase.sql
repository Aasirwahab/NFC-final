-- INSIGNAR v0.2.1 (T-060) — the rep's showcase: a video, photos, a document or a
-- link, plus one optional customer quote. Everything is optional; a rep with
-- nothing here shows nothing on their page.
--
--   * showcase_items: up to 6 per rep, ordered by position.
--   * showcase_quote: at most one per rep.
--   * RLS: the owner only. Prospect pages read through the server's service client.
--   * a public `showcase` storage bucket (skipped where the storage schema does not
--     exist, e.g. the in-process test database). Files live under `${user_id}/`.

create table public.showcase_items (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  kind         text not null check (kind in ('video', 'photo', 'document', 'link')),
  title        text check (title is null or char_length(title) between 1 and 120),
  url          text not null
                 check (url ~* '^https?://' and char_length(url) <= 2048),
  storage_path text check (storage_path is null or char_length(storage_path) <= 300),
  takeaway     text check (takeaway is null or char_length(takeaway) between 1 and 160),
  position     smallint not null default 0,
  created_at   timestamptz not null default now(),
  -- Only a photo may go without a title.
  constraint showcase_items_title_needed check (kind = 'photo' or title is not null)
);

create index showcase_items_user_position on public.showcase_items (user_id, position);

-- At most 6 items per rep, enforced here as well as in the API so two quick uploads
-- cannot slip past the route's count.
create or replace function public.showcase_items_cap()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  -- Serialise concurrent inserts for one rep.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 60));
  if (select count(*) from public.showcase_items where user_id = new.user_id) >= 6 then
    raise exception 'showcase_full' using errcode = '23514';
  end if;
  return new;
end $fn$;

create trigger showcase_items_cap
  before insert on public.showcase_items
  for each row execute function public.showcase_items_cap();

alter table public.showcase_items enable row level security;

create policy showcase_items_owner on public.showcase_items
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create table public.showcase_quote (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  quote      text not null check (char_length(quote) between 1 and 400),
  name       text check (name is null or char_length(name) <= 80),
  role       text check (role is null or char_length(role) <= 80),
  company    text check (company is null or char_length(company) <= 80),
  updated_at timestamptz not null default now()
);

create trigger showcase_quote_set_updated_at
  before update on public.showcase_quote
  for each row execute function public.set_updated_at();

alter table public.showcase_quote enable row level security;

create policy showcase_quote_owner on public.showcase_quote
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ----------------------------------------------------------- showcase bucket

do $do$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    -- Public read, because the files are shown on a page any prospect may open.
    -- Writes go only through the server (service role); no storage policy grants a
    -- browser client anything.
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('showcase', 'showcase', true, 10485760,
            array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
    on conflict (id) do nothing;
  end if;
end $do$;
