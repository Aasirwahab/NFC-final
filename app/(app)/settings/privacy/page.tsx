import { signOutAction } from '@/app/(auth)/actions';
import { SignOutButton } from '@/components/sign-out-button';
import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { SetupHeading } from '../setup-elements';
import { emailConfigured } from '@/lib/email/mailer';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'Account and privacy' };
export const dynamic = 'force-dynamic';

export default async function PrivacyPage() {
  const { userId, confirmedEmail } = await requireRep();
  const profile = await getProfile(userId);

  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>Account and privacy</SetupHeading>
        <section className={styles.settingsCard} aria-label="Account">
          <div className={styles.settingsRow}>
            <span>
              {profile?.full_name ? <bdi>{profile.full_name}</bdi> : 'Signed in'}
              <small>
                <bdi>{confirmedEmail}</bdi>
              </small>
            </span>
          </div>
          <div className={styles.accountSignOut}>
            <SignOutButton action={signOutAction} />
          </div>
        </section>
        {!emailConfigured() ? (
          <section className={styles.tile}>
            <h2 className="font-semibold">Email alerts off</h2>
            <p className="text-ink-2">Check Today for replies and shared details.</p>
          </section>
        ) : null}
      </div>
    </PageSlide>
  );
}
