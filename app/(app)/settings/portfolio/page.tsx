import Link from 'next/link';
import { commonQuestions } from '@/lib/chat/knowledge';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { getSetup } from '@/lib/rep/onboarding-store';
import { loadPortfolio } from '../portfolio-data';
import { UnansweredQuestions } from '../settings-forms';
import { ShowcaseForm } from '../showcase-form';
import { PortfolioRing, SetupHeading } from '../setup-elements';
import { PortfolioForm } from './portfolio-form';
import { PortfolioFragments } from './portfolio-fragments';
import { QuickProof } from './quick-proof';
import styles from '../../signal.module.css';
import { PageSlide } from '../../page-slide';

export const metadata = { title: 'Portfolio' };
export const dynamic = 'force-dynamic';
/** Reading a company website carries on after the answer, inside this limit. */
export const maxDuration = 60;

export default async function PortfolioPage() {
  const { userId } = await requireRep();
  const [{ business, knowledge, entries, sections, showcase }, unanswered, setup] =
    await Promise.all([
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
      // Website drafts are an extra: the page works without them.
      env.ONBOARDING_ENABLED ? getSetup(userId).catch(() => null) : null,
    ]);
  const kept = sections.filter((section) => section.kept).length;
  const uncovered = commonQuestions(knowledge).filter(({ covered }) => !covered);
  const waiting = unanswered.data?.length ?? 0;

  return (
    <PageSlide>
      <PortfolioFragments className={`${styles.signalScreen} ${styles.signalForms}`}>
        <SetupHeading>Portfolio</SetupHeading>
        <PortfolioForm
          saved={{
            company_name: business?.company_name ?? '',
            tagline: business?.tagline ?? '',
            services: (business?.services ?? []).join('\n'),
            kb_proof: entries.proof ?? '',
            kb_faq: entries.faq ?? '',
            kb_pricing: entries.pricing ?? '',
            kb_timeline: entries.timeline ?? '',
            kb_about: entries.about ?? '',
            kb_services: entries.services ?? '',
            kb_niche: entries.niche ?? '',
          }}
          site={env.ONBOARDING_ENABLED ? (setup?.site ?? 'none') : null}
          website={business?.website ?? setup?.site?.url ?? ''}
          proof={<QuickProof items={showcase.items} />}
          moreLabel={
            unanswered.error
              ? 'More · Questions couldn’t load'
              : waiting
                ? `More · ${waiting} unanswered`
                : 'More'
          }
          moreAlert={Boolean(unanswered.error)}
          more={
            <>
              {uncovered.length ? (
                <p className="text-ink-2 mt-4 text-[15px]">
                  People often ask. Not covered yet:{' '}
                  {uncovered.map(({ label }) => label.toLowerCase()).join(', ')}.
                </p>
              ) : null}
              <details className={`${styles.folded} mt-4`}>
                <summary>Photos, video and quotes</summary>
                <div className={styles.foldedBody}>
                  <ShowcaseForm items={showcase.items} quote={showcase.quote} />
                </div>
              </details>
              <details className={`${styles.folded} mt-2`} open={waiting > 0}>
                <summary>Questions prospects asked</summary>
                <div className={styles.foldedBody}>
                  <UnansweredQuestions
                    questions={unanswered.data ?? []}
                    loadError={Boolean(unanswered.error)}
                  />
                </div>
              </details>
              <details className={`${styles.folded} mt-2`}>
                <summary>Offer, tone, banned claims, topics</summary>
                <div className={styles.foldedBody}>
                  <div className={styles.ringRow}>
                    <PortfolioRing kept={kept} total={sections.length} /> {kept} of{' '}
                    {sections.length} sections kept
                  </div>
                  <EditorLink href="/settings/page-writing#pitch_hook">
                    Edit your one-line offer
                  </EditorLink>
                  <EditorLink href="/settings/page-writing#pitch_avoid">
                    Edit banned claims
                  </EditorLink>
                  <EditorLink href="/settings/page-writing#pitch-tone">Edit your tone</EditorLink>
                  <EditorLink href="/settings/topics">Manage capture topics</EditorLink>
                  <EditorLink href="/settings/card#bio">Edit your bio</EditorLink>
                </div>
              </details>
            </>
          }
        />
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
