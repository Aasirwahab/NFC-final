import { requireRep } from '@/lib/db/server';
import { ScreenHeader } from '../../../screen-header';
import { PageSlide } from '../../../page-slide';
import styles from '../../../signal.module.css';
import { DeletionRequest } from './deletion-request';

export const metadata = { title: 'Request account deletion' };

export default async function DeleteAccountPage() {
  await requireRep();

  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <ScreenHeader
          title="Request account deletion"
          back={{ href: '/settings/privacy', label: 'Account and privacy' }}
        />
        <section className={`${styles.settingsCard} grid gap-3 p-4`}>
          <p className="text-ink-2 text-sm">
            Ask to remove your sign-in, profile, leads, notes and shared details, and take your
            prospect pages offline. Your cards will need to be handled as part of the request.
          </p>
          <DeletionRequest />
        </section>
      </div>
    </PageSlide>
  );
}
