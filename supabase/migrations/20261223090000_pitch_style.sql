-- INSIGNAR: more writing styles, and one learned from the rep's own writing.
--
--   * pitch_tone   : three more styles. The first three keep their meaning, so no saved
--                    choice changes.
--   * pitch_sample : something the rep wrote themselves, for the 'mine' style. It shows how
--                    they write and is never a source of facts (lib/enrich/pitch-v14.ts).
-- Additive: code that does not know the new values keeps working.

alter table public.profiles
  drop constraint profiles_pitch_tone_check,
  add constraint profiles_pitch_tone_check
    check (pitch_tone in ('warm', 'direct', 'formal', 'playful', 'expert', 'mine')),
  add column pitch_sample text
    check (pitch_sample is null or char_length(pitch_sample) <= 600);

create or replace function public.enrichment_snapshot(p_session_id uuid)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'session', jsonb_build_object(
      'id',               s.id,
      'user_id',          s.user_id,
      'status',           s.status,
      'details_revision', s.details_revision,
      'prospect_name',    s.prospect_name,
      'prospect_company', s.prospect_company,
      'prospect_email',   s.prospect_email,
      'prospect_website', s.prospect_website,
      'niche',            s.niche,
      'problems',         to_jsonb(s.problems),
      'custom_problems',  s.custom_problems,
      'memorable_info',   s.memorable_info,
      'pitch_guidance',   s.pitch_guidance
    ),
    'rep', (select jsonb_build_object('full_name', p.full_name, 'title', p.title,
                                      'language', p.language,
                                      'pitch_tone', p.pitch_tone,
                                      'pitch_hook', p.pitch_hook,
                                      'pitch_avoid', p.pitch_avoid,
                                      'pitch_sample', p.pitch_sample,
                                      'booking_url', p.booking_url,
                                      'linkedin_url', p.linkedin_url)
              from public.profiles p where p.id = s.user_id),
    'business', (select jsonb_build_object(
                          'company_name', b.company_name,
                          'tagline',      b.tagline,
                          'website',      b.website,
                          'services',     to_jsonb(b.services),
                          'pricing',      b.pricing)
                   from public.business_profiles b where b.user_id = s.user_id),
    'knowledge', (select coalesce(jsonb_agg(jsonb_build_object('topic', k.topic, 'content', k.content)
                                            order by k.topic, k.created_at), '[]'::jsonb)
                    from public.knowledge_base k where k.user_id = s.user_id),
    'event', (select jsonb_build_object('name', e.name) from public.events e where e.id = s.event_id)
  )
  from public.sessions s
  where s.id = p_session_id and s.erasure_requested_at is null;
$fn$;
