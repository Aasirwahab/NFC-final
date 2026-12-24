import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { loadOffers } from '@/lib/rep/offer-store';
import { getSetup } from '@/lib/rep/onboarding-store';
import { PRACTICE_PERSON, practicePreview } from '@/lib/rep/practice';
import { closePracticeAction } from '../actions';
import styles from '../welcome.module.css';

export const metadata = { title: 'Practice', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function PracticePage({ searchParams }: PageProps<'/welcome/practice'>) {
  const { userId } = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const setup = await getSetup(userId);
  if (!setup?.finished || setup.practice !== 'ready') redirect('/dashboard');

  const [{ step }, profile, business, { cards }] = await Promise.all([
    searchParams,
    getProfile(userId),
    getBusinessProfile(userId),
    loadOffers(userId),
  ]);
  const name = profile?.full_name || 'Your name';
  const preview = practicePreview(name, business?.company_name ?? null, cards);
  const followup = step === 'follow-up' ? preview.followup : null;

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
            <h1>Draft for {PRACTICE_PERSON.first}</h1>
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
            <h1>{PRACTICE_PERSON.first}’s page</h1>
            <p>{PRACTICE_PERSON.name} is made up.</p>
            <article className={styles.card} aria-label="Sample prospect page">
              <strong>{name}</strong>
              <span>{[profile?.title, business?.company_name].filter(Boolean).join(' · ')}</span>
              {business?.tagline ? <p>{business.tagline}</p> : null}
              <span className={styles.sampleButton}>Save contact</span>
              {preview.offer?.headline ? <strong>{preview.offer.headline}</strong> : null}
              {preview.offer?.price ? <p>{preview.offer.price}</p> : null}
              {preview.offer?.example ? <p>Try the example</p> : null}
              {preview.offer?.steps.length ? (
                <ol className={styles.sampleSteps}>
                  {preview.offer.steps.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              ) : null}
            </article>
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
