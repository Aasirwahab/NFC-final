import Link from 'next/link';
import type { setupSteps } from '@/lib/rep/onboarding';
import { PRACTICE_PERSON } from '@/lib/rep/practice';
import { SettingsRow } from '../settings/settings-row';
import { closePracticeAction } from '../welcome/actions';
import signal from '../signal.module.css';
import styles from './first-run.module.css';

/** What Today shows before the rep has met anyone: someone to practise on, then what is left to set up. */
export function FirstRun({
  practice,
  steps,
}: {
  /** The practice person is offered: setup is on and they have not been used or removed. */
  practice: boolean;
  steps: ReturnType<typeof setupSteps>;
}) {
  const done = steps.filter((step) => step.done).length;
  return (
    <div className={styles.firstRun}>
      {practice ? (
        <article className={signal.tile} aria-label="Practice person">
          <div className={styles.practiceHead}>
            <p className={signal.label}>Practice · Nothing is sent</p>
            <form action={closePracticeAction}>
              <button className={styles.remove} name="practice" value="removed">
                Remove
              </button>
            </form>
          </div>
          <div className={styles.person}>
            <span className={styles.face} data-tint={0} aria-hidden="true">
              {PRACTICE_PERSON.initials}
            </span>
            <div>
              <h2>{PRACTICE_PERSON.name}</h2>
              <p>Made up, to try it once</p>
            </div>
          </div>
          <Link
            className={signal.primary}
            href="/welcome/practice"
            transitionTypes={['nav-forward']}
          >
            Open their page
          </Link>
        </article>
      ) : (
        <article className={signal.tile} aria-label="First person">
          <h2 className={styles.title}>Ready for your first person</h2>
          <p className={styles.hint}>Tap + when you meet someone.</p>
        </article>
      )}
      {done < steps.length ? (
        <div className={signal.settingsCard}>
          <SettingsRow
            href="/settings/setup"
            title="Finish your setup"
            subtitle={`${done} of ${steps.length} done`}
          />
        </div>
      ) : null}
    </div>
  );
}
