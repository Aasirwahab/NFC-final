import type { ProspectResolved } from '@/lib/db/landing';
import type { Showcase } from '@/lib/db/showcase';
import type { Row } from '@/lib/db/types';
import { parseContactForm } from '@/lib/domain/contact-form';
import { offeredChannels, parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { templatePitch } from '@/lib/domain/pitch';
import { boundedServices } from '@/lib/domain/services';
import { draftForChannel } from '@/lib/followup/draft';

/**
 * The made-up practice person. PURE, and that is the point.
 *
 * They are drawn from this file each time and never stored: no session, card, event, booking,
 * draft or job is ever created for them. Every list, count, export, search, digest, follow-up,
 * Autopilot run and prospect page reads those tables, so there is nothing for any of them to
 * exclude. No model writes for them either: the note and the follow-up are the app's own templates.
 */
export const PRACTICE_PERSON = {
  name: 'Sam Example',
  first: 'Sam',
  company: 'Example Ltd',
  initials: 'SE',
  event: 'Practice Expo',
} as const;

const DEFAULT_TOPIC = 'Saving time';

export type PracticeRep = {
  profile: Row<'profiles'>;
  business: Row<'business_profiles'> | null;
  showcase: Showcase;
  /** The rep's own topics; the first one is what Sam "talked about". */
  topics: string[];
};

export const practiceTopic = (topics: string[]) => topics[0]?.trim() || DEFAULT_TOPIC;

/** Sam's page: the real prospect page's own input, with the rep's real public details. */
export function practicePage(
  { profile, business, showcase, topics }: PracticeRep,
  now = new Date(),
): ProspectResolved {
  const topic = practiceTopic(topics);
  const services = boundedServices(business?.services ?? []);
  const prefs = parseFollowupPrefs(profile.followup_prefs);
  const pitch = templatePitch({
    prospectName: PRACTICE_PERSON.name,
    prospectCompany: PRACTICE_PERSON.company,
    problems: [topic],
    customProblems: null,
    repName: profile.full_name.trim().split(/\s+/)[0] ?? '',
    businessName: business?.company_name ?? null,
    services,
    eventName: PRACTICE_PERSON.event,
    hasBooking: Boolean(profile.booking_url),
  });
  return {
    audience: 'prospect',
    // Not a card code and not a session id: a request made with either finds nothing.
    code: 'PRACTICE',
    session: {
      id: 'practice',
      user_id: 'practice',
      event_id: 'practice',
      details_completed_at: now.toISOString(),
      prospect_name: PRACTICE_PERSON.name,
      prospect_company: PRACTICE_PERSON.company,
      problems: [topic],
      custom_problems: null,
      enrichment_status: 'completed',
      generated_pitch: pitch,
      rep_pitch: null,
      details_revision: 1,
      pitch_approved_revision: 1,
      first_viewed_at: null,
      chat_response_count: 0,
      registered_at: now.toISOString(),
      followup_outcome: null,
    },
    view: { state: 'completed', pitch },
    held: false,
    rep: {
      fullName: profile.full_name,
      title: profile.title,
      photoUrl: profile.photo_url,
      bookingUrl: profile.booking_url,
      linkedinUrl: profile.linkedin_url,
      callPhone: prefs.phone_off ? null : profile.phone,
      whatsappPhone: offeredChannels(prefs).includes('whatsapp') ? profile.phone : null,
      contactEmail: profile.contact_email,
      timezone: profile.timezone,
      reviewBeforeLive: false,
      contactForm: parseContactForm(profile.contact_form),
      followupPrefs: prefs,
    },
    business: business
      ? {
          companyName: business.company_name,
          tagline: business.tagline,
          logoUrl: business.logo_url,
          services,
          website: business.website,
        }
      : null,
    showcase,
    eventName: PRACTICE_PERSON.event,
    eventDate: null,
    playbook: null,
    repliesOpen: true,
    booked: false,
    bookingOpened: false,
    asked: false,
  };
}

/** The follow-up the rep would send, from the same template the app uses for a real person. */
export function practiceFollowup({ profile, business, topics }: PracticeRep) {
  return draftForChannel('email', {
    prospectName: PRACTICE_PERSON.name,
    repFullName: profile.full_name,
    eventName: PRACTICE_PERSON.event,
    problem: practiceTopic(topics),
    businessName: business?.company_name ?? null,
  })!;
}
