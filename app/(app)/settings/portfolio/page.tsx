import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { chatUsesMock } from '@/lib/ai/models';
import { commonQuestions } from '@/lib/chat/knowledge';
import { parseNiches } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { loadPortfolio } from '../portfolio-data';
import { KnowledgeForm, PlaybookForm, UnansweredQuestions } from '../settings-forms';
import { ShowcaseForm } from '../showcase-form';
import { PortfolioRing, SetupHeading } from '../setup-elements';
import { PortfolioFragments } from './portfolio-fragments';
import styles from '../../signal.module.css';

export const metadata = { title: 'Portfolio' };
export const dynamic = 'force-dynamic';

export default async function PortfolioPage() {
  const { userId } = await requireRep();
  const db = serviceClient();
  const [{ knowledge, entries, sections, showcase, playbook }, events, unanswered] =
    await Promise.all([
      loadPortfolio(userId),
      db.from('events').select('niches').eq('user_id', userId),
      db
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

  const existingProblems = new Set(playbook.map(({ problem }) => problem.trim().toLowerCase()));
  const suggestions = [
    ...new Set(
      (events.data ?? []).flatMap(({ niches }) =>
        parseNiches(niches).flatMap(({ problems }) => problems),
      ),
    ),
  ].filter((problem) => !existingProblems.has(problem.trim().toLowerCase()));
  const kept = sections.filter((section) => section.kept).length;
  const editors = {
    who: (
      <>
        <EditorLink href="/settings/card#bio">Edit your bio</EditorLink>
        <EditorLink href="/settings/card#company_name">Edit your company</EditorLink>
        <KnowledgeForm entries={entries} topics={['about']} />
      </>
    ),
    offer: (
      <>
        <EditorLink href="/settings/card#tagline">Edit your tagline and services</EditorLink>
        <EditorLink href="/settings/privacy#pitch_hook">Edit your one-line offer</EditorLink>
        <KnowledgeForm entries={entries} topics={['services', 'niche']} />
      </>
    ),
    proof: (
      <>
        <KnowledgeForm entries={entries} topics={['proof']} />
        <a href="#showcase" className={`${styles.editorLink} underline underline-offset-4`}>
          Edit showcase and testimonials
        </a>
      </>
    ),
    cases: <ShowcaseForm items={showcase.items} quote={showcase.quote} />,
    pricing: <KnowledgeForm entries={entries} topics={['pricing']} />,
    avoid: <EditorLink href="/settings/privacy#pitch_avoid">Edit banned claims</EditorLink>,
    follow: (
      <>
        <EditorLink href="/settings/privacy#pitch-tone">Edit your tone</EditorLink>
        <KnowledgeForm entries={entries} topics={['faq', 'timeline']} />
        <PlaybookForm entries={playbook} suggestions={suggestions} draftEnabled={!chatUsesMock()} />
      </>
    ),
  };

  return (
    <PortfolioFragments className={`${styles.signalScreen} ${styles.signalForms}`}>
      <SetupHeading>Portfolio</SetupHeading>
      <section className={`${styles.tile} ${styles.ringRow}`} aria-label="Portfolio completeness">
        <PortfolioRing kept={kept} total={sections.length} />
        <div>
          <p className="font-semibold">
            {kept} of {sections.length} sections kept
          </p>
          <p className="text-ink-3">What the AI may say about you</p>
        </div>
      </section>
      <div className="grid gap-2">
        {sections.map(({ id, label, kept }) => (
          <details key={id} className={styles.tile}>
            <summary className={styles.portfolioSummary}>
              <span className="font-semibold">{label}</span>
              <span className={styles.label} data-kept={kept}>
                {kept ? 'Kept' : 'Empty'}
              </span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <div className="grid gap-2 pb-2">{editors[id]}</div>
          </details>
        ))}
      </div>
      <section className={styles.tile} aria-labelledby="common-questions-heading">
        <h2 id="common-questions-heading" className={styles.label}>
          Common questions
        </h2>
        <ul>
          {commonQuestions(knowledge).map((question) => (
            <li key={question.topic}>
              <a href={`#kb-${question.topic}`} className={styles.editorLink}>
                {question.label}
                <span className={styles.label}>{question.covered ? 'Added' : 'Missing'}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <UnansweredQuestions
        questions={unanswered.data ?? []}
        loadError={Boolean(unanswered.error)}
      />
    </PortfolioFragments>
  );
}

function EditorLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={`${styles.editorLink} underline underline-offset-4`}>
      {children}
    </Link>
  );
}
