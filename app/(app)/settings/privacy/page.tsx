import { signOutAction } from '@/app/(auth)/actions';
import { SignOutButton } from '@/components/sign-out-button';
import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { Appearance, SetupHeading } from '../setup-elements';
import { PitchVoiceForm } from '../settings-forms';
import styles from '../../signal.module.css';

export const metadata = { title: 'Privacy & account' };
export const dynamic = 'force-dynamic';

export default async function PrivacyPage() {
  const { userId } = await requireRep();
  const profile = await getProfile(userId);

  return (
    <div className={`${styles.signalScreen} ${styles.signalForms}`}>
      <SetupHeading>Privacy &amp; account</SetupHeading>
      <PitchVoiceForm profile={profile} />
      <Appearance />
      <section className={styles.tile}>
        <h2 className={styles.label}>Account</h2>
        {profile?.full_name ? <p className="my-2">{profile.full_name}</p> : null}
        <SignOutButton action={signOutAction} />
      </section>
    </div>
  );
}
