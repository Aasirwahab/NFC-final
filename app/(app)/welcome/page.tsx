import { redirect } from 'next/navigation';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { loadShowcase } from '@/lib/db/showcase';
import { env } from '@/lib/env';
import { loadOffers } from '@/lib/rep/offer-store';
import { getSetup } from '@/lib/rep/onboarding-store';
import { WORK_LINK_TITLE } from '../settings/profile-write';
import { SetupFlow } from './setup-flow';

export const metadata = { title: 'Set up' };
export const dynamic = 'force-dynamic';
/** Reading a company website carries on after Next, inside this limit. */
export const maxDuration = 60;

export default async function WelcomePage() {
  const { userId } = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const [setup, profile, business, showcase, offers] = await Promise.all([
    getSetup(userId),
    getProfile(userId),
    getBusinessProfile(userId),
    loadShowcase(userId),
    loadOffers(userId),
  ]);
  if (setup?.finished && setup.practice !== 'ready') redirect('/dashboard');
  const drafts = setup?.site?.drafts;

  return (
    <SetupFlow
      start={setup?.step ?? 0}
      hasProfile={Boolean(profile)}
      photoUrl={profile?.photo_url ?? null}
      saved={{
        name: profile?.full_name ?? '',
        role: profile?.title ?? '',
        company: business?.company_name ?? '',
        booking: profile?.booking_url ?? '',
        linkedin: profile?.linkedin_url ?? '',
        website: business?.website ?? setup?.site?.url ?? '',
        work:
          showcase.items.find(({ kind, title }) => kind === 'link' && title === WORK_LINK_TITLE)
            ?.url ?? '',
        contact: profile?.contact_email ?? profile?.phone ?? '',
      }}
      offers={offers}
      site={
        setup?.site
          ? {
              url: setup.site.url,
              status: setup.site.status,
              count: drafts ? Object.keys(drafts).length : 0,
              offers: drafts?.offers,
            }
          : null
      }
    />
  );
}
