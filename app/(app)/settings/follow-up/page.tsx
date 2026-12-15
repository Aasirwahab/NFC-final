import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { SetupHeading } from '../setup-elements';
import { FollowupForm } from '../settings-forms';
import styles from '../../signal.module.css';

export const metadata = { title: 'How I follow up' };
export const dynamic = 'force-dynamic';

export default async function FollowupPage() {
  const { userId } = await requireRep();
  const profile = await getProfile(userId);

  return (
    <div className={`${styles.signalScreen} ${styles.signalForms}`}>
      <SetupHeading>How I follow up</SetupHeading>
      <FollowupForm profile={profile} />
    </div>
  );
}
