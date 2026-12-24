import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prospectFonts } from '@/app/c/[code]/fonts';
import { ProspectView } from '@/app/c/[code]/prospect-view';
import { getBusinessProfile, getProfile, listPlaybookProblems } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { loadShowcase } from '@/lib/db/showcase';
import { env } from '@/lib/env';
import { PRACTICE_PERSON, practiceFollowup, practicePage } from '@/lib/rep/practice';
import { closePracticeAction } from '../actions';
import styles from '../welcome.module.css';

export const metadata = { title: 'Practice', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * A rehearsal with a made-up person: their page, then the follow-up. Reads the rep's own details
 * and nothing else. The page below is the real prospect page, but inert: nothing on it can be
 * tapped, so nothing on it can send.
 */
export default async function PracticePage({ searchParams }: PageProps<'/welcome/practice'>) {
  const { userId } = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const [{ step }, profile, business, showcase, topics] = await Promise.all([
    searchParams,
    getProfile(userId),
    getBusinessProfile(userId),
    loadShowcase(userId),
    listPlaybookProblems(userId),
  ]);
  if (!profile) redirect('/welcome');
  const rep = { profile, business, showcase, topics };
  const followup = step === 'follow-up' ? practiceFollowup(rep) : null;

  return (
    <div className={styles.screen}>
      <header className={styles.practiceTop}>
        <p>
          <b>Practice</b> Nothing is sent.
        </p>
        <form action={closePracticeAction}>
          <button className={styles.skip} name="practice" value="removed">
            Remove
          </button>
        </form>
      </header>
      {followup ? (
        <>
          <div className={styles.body}>
            <h1>Then you follow up</h1>
            <p>Your draft to {PRACTICE_PERSON.first}. With a real person, you send it.</p>
            <article className={styles.card} aria-label="Draft follow-up">
              <strong>{followup.subject}</strong>
              <p className={styles.letter}>{followup.text}</p>
            </article>
          </div>
          <div className={styles.foot}>
            <Link href="/welcome/practice" className={styles.quiet}>
              Back
            </Link>
            <form action={closePracticeAction} className={styles.grow}>
              <button className={styles.main} name="practice" value="done">
                Done
              </button>
            </form>
          </div>
        </>
      ) : (
        <>
          <div className={styles.body}>
            <h1>What {PRACTICE_PERSON.first} sees</h1>
            <p>{PRACTICE_PERSON.first} is made up. This is your real page.</p>
            <div
              data-rep-preview
              inert
              className={`${prospectFonts} ${styles.sheet}`}
              aria-label={`${PRACTICE_PERSON.first}’s page`}
            >
              <ProspectView resolved={practicePage(rep)} preview />
            </div>
          </div>
          <div className={styles.foot}>
            <Link href="/welcome/practice?step=follow-up" className={styles.main}>
              See your follow-up
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
