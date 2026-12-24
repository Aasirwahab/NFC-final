import { notFound } from 'next/navigation';
import { chatUsesMock } from '@/lib/ai/models';
import { parseContactForm } from '@/lib/domain/contact-form';
import { getProfile, getSetupProgress } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { setupSteps } from '@/lib/rep/onboarding';
import { Appearance, SetupHeading } from '../setup-elements';
import {
  ContactFormEditor,
  FollowupFirstCard,
  PitchVoiceForm,
  PlaybookForm,
} from '../settings-forms';
import { SettingsRow } from '../settings-row';
import { loadPortfolio, loadTopicSuggestions } from '../portfolio-data';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const dynamic = 'force-dynamic';

export default async function SettingsSection({ params }: PageProps<'/settings/[section]'>) {
  const { section } = await params;
  if (!['appearance', 'topics', 'page-writing', 'setup'].includes(section)) notFound();
  const { userId } = await requireRep();

  if (section === 'appearance') {
    return (
      <SettingsScreen title="Appearance">
        <Appearance />
      </SettingsScreen>
    );
  }

  if (section === 'topics') {
    const { playbook } = await loadPortfolio(userId);
    const suggestions = await loadTopicSuggestions(userId, playbook);
    return (
      <SettingsScreen title="My topics">
        <PlaybookForm entries={playbook} suggestions={suggestions} draftEnabled={!chatUsesMock()} />
      </SettingsScreen>
    );
  }

  const profile = await getProfile(userId);
  if (section === 'page-writing') {
    return (
      <SettingsScreen title="Page and writing">
        <PitchVoiceForm profile={profile} styles={env.PITCH_V14_ENABLED} />
        <ContactFormEditor
          config={parseContactForm(profile?.contact_form)}
          first={profile?.full_name.trim().split(/\s+/)[0] || 'you'}
        />
      </SettingsScreen>
    );
  }

  const progress = await getSetupProgress(userId, profile);
  return (
    <SettingsScreen title="Finish your setup">
      <div className={styles.settingsCard}>
        {setupSteps(profile, progress).map(({ label, hint, href, done }) => (
          <SettingsRow key={label} href={href} title={label} subtitle={done ? 'Done' : hint} />
        ))}
        {env.ONBOARDING_ENABLED ? (
          <SettingsRow
            href="/welcome/practice"
            title="Practice person"
            subtitle="Made up. Nothing is sent"
          />
        ) : null}
      </div>
      {profile?.followup_prefs === null ? (
        <details className={styles.folded}>
          <summary>Booking and follow-up setup</summary>
          <div className={styles.foldedBody}>
            <FollowupFirstCard bookingUrl={profile.booking_url} />
          </div>
        </details>
      ) : null}
    </SettingsScreen>
  );
}

function SettingsScreen({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <PageSlide>
      <div className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>{title}</SetupHeading>
        {children}
      </div>
    </PageSlide>
  );
}
