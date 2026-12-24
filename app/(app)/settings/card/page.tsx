import Link from 'next/link';
import { publicProfileCheck } from '@/lib/domain/public-profile';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { getSetup } from '@/lib/rep/onboarding-store';
import { SetupHeading } from '../setup-elements';
import { PortfolioFragments } from '../portfolio/portfolio-fragments';
import { CardEditor } from './card-editor';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'My profile' };
export const dynamic = 'force-dynamic';

/** These two moved from this screen to Portfolio. */
const IN_PORTFOLIO = new Set(['#tagline', '#services']);

export default async function PublicCardPage() {
  const { userId } = await requireRep();
  const [profile, business, setup, liveCards] = await Promise.all([
    getProfile(userId),
    getBusinessProfile(userId),
    env.ONBOARDING_ENABLED ? getSetup(userId).catch(() => null) : null,
    serviceClient()
      .from('cards')
      .select('id')
      .eq('user_id', userId)
      .not('verified_at', 'is', null)
      .is('screen_issued_at', null)
      .eq('lead_page', false)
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
        <PortfolioFragments className={`${styles.signalScreen}`}>
          <CardEditor
            profile={profile}
            business={business}
            website={business ? (business.website ?? '') : (setup?.site?.url ?? '')}
            live={Boolean(profile && hasLiveCard)}
          >
            <details className={styles.folded}>
              <summary>Public profile check</summary>
              <div className={styles.foldedBody}>
                <p className="mt-2">
                  {fields.filter((field) => field.present).length} of {fields.length} details added
                </p>
                <ul>
                  {fields.map((field) => (
                    <li key={field.label}>
                      <Link
                        className={styles.editorLink}
                        href={
                          IN_PORTFOLIO.has(field.href)
                            ? `/settings/portfolio${field.href}`
                            : field.href
                        }
                      >
                        {field.label}
                        <span className={styles.label}>{field.present ? 'Added' : 'Add'}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          </CardEditor>
        </PortfolioFragments>
      </div>
    </PageSlide>
  );
}
