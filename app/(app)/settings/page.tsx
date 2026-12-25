import { SettingsRow } from './settings-row';
import { isStaffEmail } from '@/lib/auth/staff-check';
import { requireRep } from '@/lib/db/server';
import { getProfile, getSetupProgress } from '@/lib/db/rep';
import { env } from '@/lib/env';
import { crmConnection } from '@/lib/crm/store';
import { getTeam } from '@/lib/db/team';
import { setupSteps } from '@/lib/rep/onboarding';
import { emailConfigured } from '@/lib/email/mailer';
import { ScreenHeader } from '../screen-header';
import { PageSlide } from '../page-slide';
import { RepFace } from '../rep-face';
import styles from '../signal.module.css';

export const metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const rep = await requireRep();
  const [profile, crm, team] = await Promise.all([
    getProfile(rep.userId),
    crmConnection(rep.userId),
    // A failed team read hides one row; it must not take Settings down.
    getTeam(rep.userId).catch(() => null),
  ]);
  const progress = await getSetupProgress(rep.userId, profile);
  const steps = setupSteps(profile, progress);
  const done = steps.filter((step) => step.done).length;

  return (
    <PageSlide>
      <div className={styles.settingsScreen}>
        <ScreenHeader back={{ href: '/dashboard', label: 'Today' }} title="Settings" />
        {done < steps.length ? (
          <div className={styles.settingsCard}>
            <SettingsRow
              href="/settings/setup"
              title="Finish your setup"
              subtitle={`${done} of ${steps.length} done`}
            />
          </div>
        ) : null}

        <h2 className={styles.label}>You</h2>
        <div className={styles.settingsCard}>
          <SettingsRow
            href={progress.booking ? '/settings/card' : '/settings/card#booking_url'}
            title="My profile"
            face={<RepFace name={profile?.full_name} photoUrl={profile?.photo_url} />}
            subtitle="Name, photo, links, booking"
            warning={progress.booking ? undefined : 'Add a booking link'}
          />
          <SettingsRow
            href="/settings/portfolio"
            title="Portfolio"
            subtitle="What you do, proof, common questions"
          />
          {env.ONBOARDING_ENABLED && (
            <SettingsRow
              href="/welcome?fill=ai"
              title="Fill with my AI"
              subtitle="Review a private draft"
            />
          )}
          <SettingsRow
            href="/settings/topics"
            title="My topics"
            subtitle="Suggested while you capture"
          />
        </div>

        <h2 className={styles.label}>Their page</h2>
        <div className={styles.settingsCard}>
          <SettingsRow
            href="/settings/page-writing"
            title="Page and writing"
            subtitle="Tone, review, contact form"
          />
          <SettingsRow
            href="/settings/follow-up"
            title="Follow-up"
            subtitle="Channels, in your order"
          />
        </div>

        <h2 className={styles.label}>Your work</h2>
        <div className={styles.settingsCard}>
          <SettingsRow href="/events" title="Events" subtitle="Prep, people and results" />
          <SettingsRow href="/cards" title="NFC cards" subtitle="Stock, assigned, lost" />
          {env.CRM_ENABLED ? (
            <SettingsRow
              href="/settings/crm"
              title="CRM"
              subtitle={
                crm?.status === 'connected'
                  ? 'HubSpot connected'
                  : crm
                    ? 'Reconnect'
                    : 'Not connected'
              }
              warning={crm?.status === 'reconnect' ? 'Reconnect' : undefined}
            />
          ) : null}
          {team ? <SettingsRow href="/settings/team" title="Team" subtitle={team.name} /> : null}
        </div>

        <h2 className={styles.label}>Account</h2>
        <div className={styles.settingsCard}>
          <SettingsRow
            href="/settings/privacy"
            title="Account and privacy"
            subtitle={
              env.RIGHT_MOMENT_ENABLED ? 'Sign out, alerts, privacy' : 'Sign out, data, notices'
            }
            warning={emailConfigured() ? undefined : 'Email alerts off'}
          />
          <SettingsRow
            href="/settings/appearance"
            title="Appearance"
            subtitle="Light, dark or system"
          />
          {isStaffEmail(rep.confirmedEmail, env.STAFF_EMAILS) ? (
            <SettingsRow href="/ops" title="Operator console" subtitle="Staff tools" />
          ) : null}
        </div>
      </div>
    </PageSlide>
  );
}
