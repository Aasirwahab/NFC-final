import { redirect } from 'next/navigation';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { availableProviders, getConnection } from '@/lib/mailbox';
import { workDomain } from '@/lib/rep/setup-ai';
import { readDraft } from './drafts';
import { SetupFlow } from './setup-flow';
import { SampleMail, sampleFor } from './sample';
import { Mailbox } from './mailbox';

export const metadata = { title: 'Set up' };
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export default async function WelcomePage({ searchParams }: PageProps<'/welcome'>) {
  const { userId, email } = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const [draft, params] = await Promise.all([readDraft(userId), searchParams]);
  const fill = params.fill === 'ai';
  if (draft.finished && !fill) {
    if (!draft.stage || draft.practice !== 'ready') redirect('/dashboard');
    if (draft.stage === 'mail' && env.AUTOPILOT_ENABLED) {
      const providers = availableProviders();
      if (providers.length && (await getConnection(userId))?.status !== 'connected')
        return (
          <Mailbox providers={providers} failed={!!params.mailbox}>
            <SampleMail sample={await sampleFor(userId)} mailbox />
          </Mailbox>
        );
    }
    redirect(
      draft.stage === 'follow-up' ? '/welcome/practice?step=follow-up' : '/welcome/practice',
    );
  }
  const [profile, business] = await Promise.all([getProfile(userId), getBusinessProfile(userId)]);
  return (
    <SetupFlow
      key={userId + String(fill)}
      owner={userId}
      fill={fill}
      agent={env.SETUP_AGENT_ENABLED}
      initial={draft}
      suggestion={workDomain(email) ? email : ''}
      photoUrl={profile?.photo_url}
      saved={{
        name: profile?.full_name ?? '',
        role: profile?.title ?? '',
        company: business?.company_name ?? '',
        one_line: business?.tagline ?? '',
        website: business?.website ?? '',
        linkedin: profile?.linkedin_url ?? '',
        booking_link: profile?.booking_url ?? '',
        contact: profile?.contact_email ?? profile?.phone ?? '',
      }}
    />
  );
}
