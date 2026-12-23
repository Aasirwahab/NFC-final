import Link from 'next/link';
import { publicProfileCheck } from '@/lib/domain/public-profile';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { SetupHeading } from '../setup-elements';
import { CardEditor } from './card-editor';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'My profile' };
export const dynamic = 'force-dynamic';

export default async function PublicCardPage() {
  const { userId } = await requireRep();
  const [profile, business, liveCards] = await Promise.all([
    getProfile(userId),
    getBusinessProfile(userId),
    serviceClient()
      .from('cards')
      .select('id')
      .eq('user_id', userId)
      .not('verified_at', 'is', null)
      .is('screen_issued_at', null)
      .in('status', ['available', 'assigned'])
      .eq('prospect_details_removed', false)
      .limit(1),
  ]);
  const hasLiveCard = Boolean(readOne('rep live card read', liveCards)?.length);
  const fields = publicProfileCheck(profile, business);

  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>My profile</SetupHeading>
        <CardEditor profile={profile} business={business} live={Boolean(profile && hasLiveCard)} />
        <details className={styles.folded}>
          <summary>Public profile check</summary>
          <div className={styles.foldedBody}>
            <p className="mt-2">
              {fields.filter((field) => field.present).length} of {fields.length} details added
            </p>
            <ul>
              {fields.map((field) => (
                <li key={field.label}>
                  <Link className={styles.editorLink} href={field.href}>
                    {field.label}
                    <span className={styles.label}>{field.present ? 'Added' : 'Missing'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </details>
      </div>
    </PageSlide>
  );
}
