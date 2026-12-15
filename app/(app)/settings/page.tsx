import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { signOutAction } from '@/app/(auth)/actions';
import { SignOutButton } from '@/components/sign-out-button';
import { isStaffEmail } from '@/lib/auth/staff-check';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { parseBookingUrl } from '@/lib/booking/link';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { CardPreview } from './card-preview';
import { loadPortfolio } from './portfolio-data';
import { Appearance, PortfolioRing } from './setup-elements';
import { FollowupFirstCard } from './settings-forms';
import { offeredChannels, parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { channelLabels } from '@/lib/domain/prospect-requests-view';
import styles from '../signal.module.css';

export const metadata = { title: 'Setup' };
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const rep = await requireRep();
  const db = serviceClient();
  const [{ profile, business, sections }, stock, liveCards] = await Promise.all([
    loadPortfolio(rep.userId),
    db
      .from('cards')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', rep.userId)
      .not('verified_at', 'is', null)
      .is('screen_issued_at', null)
      .eq('status', 'available'),
    db
      .from('cards')
      .select('id')
      .eq('user_id', rep.userId)
      .not('verified_at', 'is', null)
      .is('screen_issued_at', null)
      .in('status', ['available', 'assigned'])
      .eq('prospect_details_removed', false)
      .limit(1),
  ]);
  readOne('rep card stock read', stock);
  const hasLiveCard = Boolean(readOne('rep live card read', liveCards)?.length);
  const kept = sections.filter((section) => section.kept).length;

  return (
    <div className={styles.signalScreen}>
      <header className={`${styles.rowBetween} flex-wrap`}>
        <h1 className={styles.screenTitle}>Setup</h1>
        {profile && hasLiveCard ? (
          <span className={styles.status} data-status="Live">
            Card live
          </span>
        ) : null}
      </header>
      {!parseBookingUrl(profile?.booking_url) ? (
        <aside className={styles.bookingWarning}>
          <Link href="/settings/card#booking_url">Add a booking link</Link>
        </aside>
      ) : null}
      {profile && profile.followup_prefs === null ? (
        <FollowupFirstCard bookingUrl={profile.booking_url} />
      ) : null}
      <Appearance />
      <div className={styles.setupTiles}>
        <SetupTile href="/settings/portfolio" title="01 Portfolio">
          <div className={styles.ringRow}>
            <PortfolioRing kept={kept} total={sections.length} />
            <div>
              <p>What AI can say about you</p>
              <p className="text-ink-3">Sections kept</p>
            </div>
          </div>
        </SetupTile>
        <SetupTile href="/settings/card" title="02 My profile">
          <CardPreview
            name={profile?.full_name ?? ''}
            title={profile?.title}
            company={business?.company_name}
            photoUrl={profile?.photo_url}
            logoUrl={business?.logo_url}
          />
        </SetupTile>
        <SetupTile href="/cards" title="03 NFC cards">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className={`${styles.number} text-4xl`}>{stock.count ?? 0}</span>
            <span>in stock</span>
          </div>
        </SetupTile>
        <SetupTile href="/settings/privacy" title="04 Account">
          <p>{profile?.review_before_live ? 'Review before live' : 'Auto-publish'}</p>
        </SetupTile>
        <SetupTile href="/settings/follow-up" title="05 Follow-up">
          <p className="truncate">
            {offeredChannels(parseFollowupPrefs(profile?.followup_prefs))
              .map((channel) => channelLabels[channel])
              .join(' · ') || 'Not set'}
          </p>
        </SetupTile>
      </div>
      <section className={styles.tile} aria-labelledby="account-heading">
        <h2 id="account-heading" className={styles.label}>
          Signed in as
        </h2>
        <p className="my-2 truncate">{rep.confirmedEmail}</p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {isStaffEmail(rep.confirmedEmail, env.STAFF_EMAILS) ? (
            <Link href="/ops" className="text-[13px] underline underline-offset-2">
              Operator console
            </Link>
          ) : null}
          <SignOutButton action={signOutAction} />
        </div>
      </section>
    </div>
  );
}

function SetupTile({
  href,
  title,
  children,
}: {
  href: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} className={`${styles.tile} ${styles.setupTile}`}>
      <span className={`${styles.label} ${styles.rowBetween}`}>
        {title}
        <ChevronRight size={18} aria-hidden="true" />
      </span>
      {children}
    </Link>
  );
}
