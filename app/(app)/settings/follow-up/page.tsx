import { getAutopilotSettings } from '@/lib/autopilot/view';
import { DEFAULT_SEND_MINUTE } from '@/lib/autopilot/types';
import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { availableProviders, getConnection } from '@/lib/mailbox';
import { SetupHeading } from '../setup-elements';
import { FollowupFirstCard, FollowupForm } from '../settings-forms';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';
import { AutopilotCard } from './autopilot-card';

export const metadata = { title: 'Follow-up' };
export const dynamic = 'force-dynamic';

export default async function FollowupPage({ searchParams }: PageProps<'/settings/follow-up'>) {
  const { userId } = await requireRep();
  const profile = await getProfile(userId);
  const { mailbox } = await searchParams;

  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>Follow-up</SetupHeading>
        {env.AUTOPILOT_ENABLED ? (
          <Autopilot userId={userId} result={typeof mailbox === 'string' ? mailbox : undefined} />
        ) : null}
        <FollowupForm profile={profile} />
        {profile?.followup_prefs === null ? (
          <details className={styles.folded}>
            <summary>Quick setup</summary>
            <div className={styles.foldedBody}>
              <FollowupFirstCard bookingUrl={profile.booking_url} />
            </div>
          </details>
        ) : null}
      </div>
    </PageSlide>
  );
}

async function Autopilot({ userId, result }: { userId: string; result?: string }) {
  const [settings, connection] = await Promise.all([
    getAutopilotSettings(userId),
    getConnection(userId),
  ]);
  return (
    <AutopilotCard
      providers={availableProviders()}
      connection={connection}
      enabled={Boolean(settings?.enabled && !settings.paused)}
      sendMinute={settings?.sendMinute ?? DEFAULT_SEND_MINUTE}
      result={result}
    />
  );
}
