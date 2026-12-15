import type { SetupProgress } from '@/lib/db/rep';
import type { Row } from '@/lib/db/types';
import { linkedinHref } from '@/lib/domain/linkedin';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';

type PublicProfile = Pick<
  Row<'profiles'>,
  'full_name' | 'title' | 'contact_email' | 'phone' | 'linkedin_url'
>;

export function firstLeadSteps(profile: PublicProfile | null, progress: SetupProgress) {
  const hasContact = Boolean(
    progress.booking ||
    emailHref(profile?.contact_email) ||
    phoneHref(profile?.phone) ||
    linkedinHref(profile?.linkedin_url ?? null),
  );

  return [
    {
      label: 'Set up your profile',
      hint: 'Add a photo, your name and title, and a way to contact you.',
      href: '/settings/card',
      done: Boolean(
        progress.photo && profile?.full_name.trim() && profile?.title?.trim() && hasContact,
      ),
    },
    {
      label: 'Set up your portfolio',
      hint: 'Add a service, tagline or a problem you help customers solve.',
      href: '/settings/portfolio',
      done: progress.business || progress.playbook,
    },
    {
      label: 'Tap your first card or show your QR',
      hint: 'Tap a card with your phone, or open My QR and ask someone to scan it.',
      href: '/cards',
      done: progress.tapTested,
    },
  ];
}
