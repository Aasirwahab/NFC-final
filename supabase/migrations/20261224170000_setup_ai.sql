-- BEGIN ROLLBACK
-- drop function public.approve_setup(uuid,jsonb), public.setup_agent(text,jsonb), public.setup_link(uuid,text,jsonb);
-- alter table public.rep_setup drop column agent_hash, drop column agent_until, drop column agent_seed,
--   drop column agent_draft, drop column agent_writes, drop column welcome_stage;
-- END ROLLBACK
set local lock_timeout = '5s';

-- Inherits the service-only grants and auth.users deletion cascade.
alter table public.rep_setup
  add column agent_hash text unique check (agent_hash ~ '^[0-9a-f]{64}$'),
  add column agent_until timestamptz,
  add column agent_seed jsonb not null default '{}',
  add column agent_draft jsonb not null default '{}',
  add column agent_writes smallint not null default 0 check (agent_writes between 0 and 20),
  add column welcome_stage text check (welcome_stage in ('mail','practice','follow-up'));

create function public.setup_link(p_user_id uuid,p_hash text,p_seed jsonb)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  insert into rep_setup(user_id) values(p_user_id) on conflict do nothing;
  update rep_setup set agent_hash=nullif(p_hash,''),
    agent_until=case when p_hash<>'' then clock_timestamp()+interval '30 minutes' end,
    agent_draft=case when p_hash<>'' then '{}'::jsonb else agent_draft end,
    agent_seed=case when p_hash<>'' then p_seed else '{}'::jsonb end, agent_writes=0
    where user_id=p_user_id;
end $$;

-- The token path has no rep id parameter and returns only setup facts.
create function public.setup_agent(p_hash text,p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  r rep_setup;
  merged jsonb;
begin
  select * into r from rep_setup where agent_hash=p_hash for update;
  if not found or r.agent_until is null or r.agent_until<=clock_timestamp() then return null; end if;
  merged := r.agent_draft || (p_patch - array(select jsonb_object_keys(r.agent_seed)));
  if merged <> r.agent_draft then
    if r.agent_writes>=20 then return '{"limit":true}'; end if;
    update rep_setup set agent_draft=merged, agent_writes=agent_writes+1 where agent_hash=p_hash;
  end if;
  return jsonb_build_object('seed',r.agent_seed,'draft',merged);
end $$;

-- Approval and token revocation serialize with fills. Only the displayed patch is saved.
create function public.approve_setup(p_user_id uuid,p_data jsonb)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  p jsonb := p_data->'profile';
  b jsonb := p_data->'business';
  k text;
  old profiles;
begin
  insert into rep_setup(user_id) values(p_user_id) on conflict do nothing;
  update rep_setup set step=3, finished_at=coalesce(finished_at,now()),
    welcome_stage=case when finished_at is null then 'mail' else welcome_stage end,
    agent_hash=null,agent_until=null,agent_seed='{}',agent_draft='{}',agent_writes=0
    where user_id=p_user_id;
  if p_data ? 'reading' then
    update rep_setup set site_status='kept',site_drafts=null,site_started_at=null,
      site_url=case when p_data ? 'reviewedSite' then nullif(p_data->>'reviewedSite','') else site_url end
      where user_id=p_user_id and site_started_at=(p_data->>'reading')::timestamptz
      and (site_status='ready' or p_data ? 'reviewedSite');
  end if;
  if p_data ? 'skip' then return; end if;
  select * into old from profiles where id=p_user_id for update;
  if p ? 'contact_email' and old.contact_email is distinct from (p_data->>'old_email')
    or p ? 'phone' and old.phone is distinct from (p_data->>'old_phone') then
    raise exception 'contact changed';
  end if;
  insert into profiles(id,full_name,title,booking_url,linkedin_url,phone,contact_email,photo_url)
    values(p_user_id,coalesce(p->>'full_name',old.full_name),p->>'title',p->>'booking_url',p->>'linkedin_url',
      p->>'phone',p->>'contact_email',p->>'photo_url')
  on conflict(id) do update set
    full_name=excluded.full_name,
    title=case when p ? 'title' then excluded.title else profiles.title end,
    linkedin_url=case when p ? 'linkedin_url' then excluded.linkedin_url else profiles.linkedin_url end,
    booking_url=case when p ? 'booking_url' then excluded.booking_url else profiles.booking_url end,
    phone=case when p ? 'phone' then excluded.phone else profiles.phone end,
    contact_email=case when p ? 'contact_email' then excluded.contact_email else profiles.contact_email end,
    photo_url=coalesce(excluded.photo_url,profiles.photo_url);
  if b ? 'company_name' then
    insert into business_profiles(user_id,company_name,tagline,website)
      values(p_user_id,b->>'company_name',b->>'tagline',b->>'website')
    on conflict(user_id) do update set
      company_name=coalesce(nullif(excluded.company_name,''),business_profiles.company_name),
      tagline=case when b ? 'tagline' then excluded.tagline else business_profiles.tagline end,
      website=case when b ? 'website' then excluded.website else business_profiles.website end;
  end if;
  foreach k in array array['faq','proof'] loop
    if p_data ? k then
      -- Fill from Settings must never replace notes the rep already wrote.
      update knowledge_base set content=case
        when position((p_data->>k) in content)>0 then content
        else concat_ws(E'\n\n',nullif(content,''),p_data->>k) end where user_id=p_user_id and topic=k and source='manual';
      if not found then insert into knowledge_base(user_id,topic,content) values(p_user_id,k,p_data->>k); end if;
    end if;
  end loop;
  if p_data ? 'topics' then
    perform pg_advisory_xact_lock(hashtextextended('rep_offers:' || p_user_id::text, 0));
    insert into playbook_entries(user_id,problem,created_at)
      select p_user_id,t,clock_timestamp()+n*interval '1 millisecond'
      from jsonb_array_elements_text(p_data->'topics') with ordinality as items(t,n)
      on conflict(user_id,lower(problem)) do nothing;
  end if;
  if jsonb_array_length(p_data->'cards')>0 then
    perform pg_advisory_xact_lock(hashtextextended('rep_offers:' || p_user_id::text, 0));
    if exists (
      select from playbook_entries as entry join jsonb_array_elements(p_data->'cards') as card
        on lower(entry.problem)=lower(card->>'topic')
      where entry.user_id=p_user_id and (entry.headline is not null or entry.price is not null
        or entry.resource_url is not null or cardinality(entry.checks)>0)
    ) then raise exception 'offer changed'; end if;
    perform save_rep_offers(p_user_id,p_data->'cards',null,null);
  end if;
end $$;

revoke execute on function public.approve_setup(uuid,jsonb), public.setup_agent(text,jsonb), public.setup_link(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.approve_setup(uuid,jsonb), public.setup_agent(text,jsonb), public.setup_link(uuid,text,jsonb) to service_role;
