import type { SetupProgress } from '@/lib/db/rep';
import type { Row } from '@/lib/db/types';
import { linkedinHref } from '@/lib/domain/linkedin';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';

/** First-time setup: what is asked, who sees it, and the one checklist. PURE. */

type PublicProfile = Pick<
  Row<'profiles'>,
  'full_name' | 'title' | 'contact_email' | 'phone' | 'linkedin_url'
>;

/** The one setup checklist: Today, Settings and Finish your setup all read this. */
export function setupSteps(profile: PublicProfile | null, progress: SetupProgress) {
  return [
    {
      label: 'My profile',
      hint: 'Add your photo and role',
      href: '/settings/card',
      done: Boolean(progress.photo && profile?.full_name.trim() && profile.title?.trim()),
    },
    {
      label: 'How they reach you',
      hint: 'Add a booking link, phone or email',
      href: '/settings/card#booking_url',
      done: Boolean(
        progress.booking ||
        emailHref(profile?.contact_email) ||
        phoneHref(profile?.phone) ||
        linkedinHref(profile?.linkedin_url ?? null),
      ),
    },
    {
      label: 'Portfolio',
      hint: 'Add what you do',
      href: '/settings/portfolio',
      done: progress.business,
    },
    {
      label: 'My topics',
      hint: 'Add what you usually talk about',
      href: '/settings/topics',
      done: progress.playbook,
    },
    {
      label: 'First card or QR',
      hint: 'Tap a card, or show your QR',
      href: '/cards#tap-guide',
      done: progress.tapTested,
    },
  ];
}

export const LAST_STEP = 3;

/** The topics offered on the third screen. */
export const TOPICS = [
  'Hiring',
  'Finding investors',
  'More customers',
  'Saving time',
  'Follow-ups going cold',
  'Messy CRM',
  'Looking for a partner',
] as const;

export type Practice = 'ready' | 'done' | 'removed';
export type SiteStatus = 'reading' | 'ready' | 'empty' | 'failed' | 'kept';

/**
 * Only an account nobody has used yet is sent to setup, or one that started and has not
 * finished. With a person already saved it never interrupts: that rep is at work.
 */
export function needsWelcome(input: {
  setup: { finished: boolean } | null;
  sessions: number;
  events: number;
  profile: Pick<
    Row<'profiles'>,
    'title' | 'photo_url' | 'booking_url' | 'bio' | 'linkedin_url' | 'phone' | 'contact_email'
  > | null;
  progress: SetupProgress;
}): boolean {
  if (input.sessions > 0) return false;
  if (input.setup) return !input.setup.finished;
  const { profile, progress } = input;
  return !(
    input.events > 0 ||
    profile?.title?.trim() ||
    profile?.photo_url?.trim() ||
    profile?.booking_url?.trim() ||
    profile?.bio?.trim() ||
    profile?.linkedin_url?.trim() ||
    profile?.phone?.trim() ||
    profile?.contact_email?.trim() ||
    progress.business ||
    progress.playbook ||
    progress.tapTested
  );
}

/** What a rep types for a link: "acme.com" means https://acme.com. Blank stays blank. */
export function withHttps(value: string): string {
  const text = value.trim();
  if (!text) return '';
  return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
}

/** "Phone or email", as one box. Null when it is neither. */
export function splitContact(
  value: string,
): { contact_email: string | null; phone: string | null } | null {
  const text = value.trim();
  if (emailHref(text)) return { contact_email: text, phone: null };
  if (phoneHref(text)) return { contact_email: null, phone: text };
  return null;
}

export const siteHost = (url: string | null | undefined): string => {
  try {
    return new URL(url ?? '').hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
