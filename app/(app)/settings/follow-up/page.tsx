import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { SetupHeading } from '../setup-elements';
import { FollowupFirstCard, FollowupForm } from '../settings-forms';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'Follow-up' };
export const dynamic = 'force-dynamic';

export default async function FollowupPage() {
  const { userId } = await requireRep();
  const profile = await getProfile(userId);

  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>Follow-up</SetupHeading>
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
