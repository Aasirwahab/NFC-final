import Link from 'next/link';
import { commonQuestions } from '@/lib/chat/knowledge';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { loadPortfolio } from '../portfolio-data';
import { KnowledgeForm, UnansweredQuestions } from '../settings-forms';
import { ShowcaseForm } from '../showcase-form';
import { PortfolioRing, SetupHeading } from '../setup-elements';
import { PortfolioFragments } from './portfolio-fragments';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'Portfolio' };
export const dynamic = 'force-dynamic';

const subjects = [
  {
    label: 'Services',
    topics: ['services', 'niche'],
    link: ['/settings/card#tagline', 'Edit your tagline and services'],
  },
  { label: 'Pricing', topics: ['pricing'] },
  { label: 'Common questions', topics: ['faq'] },
  { label: 'Timeline', topics: ['timeline'] },
  { label: 'Proof or examples', topics: ['proof'] },
  { label: 'About', topics: ['about'], link: ['/settings/card#bio', 'Edit your bio'] },
] as const;

export default async function PortfolioPage() {
  const { userId } = await requireRep();
  const [{ knowledge, entries, sections, showcase }, unanswered] = await Promise.all([
    loadPortfolio(userId),
    serviceClient()
      .from('chat_unanswered')
      .select('id, question, sessions!inner(status, erasure_requested_at)')
      .eq('user_id', userId)
      .eq('sessions.status', 'active')
      .is('sessions.erasure_requested_at', null)
      .is('resolved_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(20),
  ]);
  const saved = new Set(
    knowledge.filter(({ content }) => content?.trim()).map(({ topic }) => topic),
  );
  const filled = subjects.filter(({ topics }) => topics.some((topic) => saved.has(topic))).length;
  const kept = sections.filter((section) => section.kept).length;

  return (
    <PageSlide>
      <PortfolioFragments className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>Portfolio</SetupHeading>
        <section className={styles.settingsFormCard} aria-label="Portfolio completeness">
          <p>
            {filled} of {subjects.length} filled
          </p>
          <small className={styles.eventReadiness}>What the assistant may say about you</small>
        </section>
        {subjects.map((subject) => (
          <details key={subject.label} className={styles.folded}>
            <summary className={styles.portfolioWorkRow}>
              <span>
                {subject.label}
                <small>
                  {subject.topics.some((topic) => saved.has(topic)) ? 'Added' : 'Missing'}
                </small>
              </span>
            </summary>
            <div className={styles.foldedBody}>
              {'link' in subject ? (
                <EditorLink href={subject.link[0]}>{subject.link[1]}</EditorLink>
              ) : null}
              <KnowledgeForm entries={entries} topics={subject.topics} />
            </div>
          </details>
        ))}
        <h2 className={styles.label}>Proof and quotes</h2>
        <details className={styles.folded}>
          <summary>Manage work and quotes</summary>
          <div className={styles.foldedBody}>
            <ShowcaseForm items={showcase.items} quote={showcase.quote} />
          </div>
        </details>

        <details className={styles.folded} data-alert={unanswered.error ? true : undefined}>
          <summary>
            {unanswered.error
              ? 'More · Questions couldn’t load'
              : unanswered.data?.length
                ? `More · ${unanswered.data.length} unanswered`
                : 'More'}
          </summary>
          <div className={styles.foldedBody}>
            <div className={styles.ringRow}>
              <PortfolioRing kept={kept} total={sections.length} /> {kept} of {sections.length}{' '}
              sections kept
            </div>
            <EditorLink href="/settings/card#company_name">Edit your company</EditorLink>
            <EditorLink href="/settings/page-writing#pitch_hook">
              Edit your one-line offer
            </EditorLink>
            <EditorLink href="/settings/page-writing#pitch_avoid">Edit banned claims</EditorLink>
            <EditorLink href="/settings/page-writing#pitch-tone">Edit your tone</EditorLink>
            <EditorLink href="/settings/topics">Manage capture topics</EditorLink>
            <ul aria-label="Common question coverage">
              {commonQuestions(knowledge).map((question) => (
                <li key={question.topic}>
                  <a href={`#kb-${question.topic}`} className={styles.editorLink}>
                    {question.label}
                    <span className={styles.label}>{question.covered ? 'Added' : 'Missing'}</span>
                  </a>
                </li>
              ))}
            </ul>
            <UnansweredQuestions
              questions={unanswered.data ?? []}
              loadError={Boolean(unanswered.error)}
            />
          </div>
        </details>
      </PortfolioFragments>
    </PageSlide>
  );
}

function EditorLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={`${styles.editorLink} underline underline-offset-4`}>
      {children}
    </Link>
  );
}
