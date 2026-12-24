import { Meet, Practice } from './meet';
import { redirect } from 'next/navigation';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { getSetup } from '@/lib/rep/onboarding-store';
import { sampleFor, SampleMail } from '../sample';
import { Face, ProgressBar } from '../elements';
import { closePracticeAction } from '../actions';
import s from '../welcome.module.css';
export const metadata = { title: 'Practice', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function PracticePage({ searchParams }: PageProps<'/welcome/practice'>) {
  const { userId } = await requireRep();
  if (!env.ONBOARDING_ENABLED) redirect('/dashboard');
  const setup = await getSetup(userId);
  if (!setup?.finished || setup.practice !== 'ready') redirect('/dashboard');

  const [{ step }, sample] = await Promise.all([searchParams, sampleFor(userId)]);
  const { name, company, photo, offer } = sample;
  return (
    <div className={s.screen}>
      <ProgressBar step={4} />
      <div className={s.body}>
        <h1>You’re ready</h1>
        <p>This is what people get.</p>
        <article className={s.phone + ' ' + s.in} aria-label="Sample prospect page">
          <div className={s.who}>
            <Face name={name} photo={photo} />
            <div>
              <b dir="auto">{name}</b>
              <div className={s.role} dir="auto">
                {company}
              </div>
            </div>
          </div>
          <div className={s.go}>Save contact</div>
          {offer?.headline && <strong dir="auto">{offer.headline}</strong>}
          {offer?.price && <div dir="auto">{offer.price}</div>}
          {offer?.example && <div className={s.ex}>See the example</div>}
          {offer?.steps.length ? (
            <ol>
              {offer.steps.map((item, i) => (
                <li key={i} dir="auto">
                  {item}
                </li>
              ))}
            </ol>
          ) : null}
        </article>
        <div className={s.banner}>Sam is made up. Nothing is sent.</div>
      </div>
      <footer className={s.foot}>
        <Meet />
        <Practice open={step === 'follow-up'}>
          <SampleMail sample={sample} />
          <form action={closePracticeAction}>
            <button className={s.link} name="practice" value="removed">
              Remove Sam
            </button>
          </form>
        </Practice>
      </footer>
    </div>
  );
}
