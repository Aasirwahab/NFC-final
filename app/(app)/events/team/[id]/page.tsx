import { notFound } from 'next/navigation';
import { ReportNote, reportStats, TopicCounts } from '@/components/report-numbers';
import { requireRep } from '@/lib/db/server';
import { getTeamReport, listTeamEvents, TeamError } from '@/lib/db/team';
import { money } from '@/lib/domain/stand-cost';
import type { TeamReport } from '@/lib/domain/team-report';
import { isUuid } from '@/lib/domain/ids';
import { env } from '@/lib/env';
import { formatEventDate } from '@/lib/rep/events';
import { PageSlide } from '../../../page-slide';
import { ScreenHeader } from '../../../screen-header';
import styles from '../../../signal.module.css';
import { CostForm } from './cost-form';
import { EventSwitch } from './event-switch';
import { ShareReport } from './share-report';

export const metadata = { title: 'Event report' };
export const dynamic = 'force-dynamic';

export default async function EventReportPage({ params }: PageProps<'/events/team/[id]'>) {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  let loaded: [TeamReport, Awaited<ReturnType<typeof listTeamEvents>>] | null = null;
  try {
    loaded = await Promise.all([getTeamReport(rep.userId, id), listTeamEvents(rep.userId)]);
  } catch (error) {
    // Not a manager here (any more) looks the same as no such event.
    if (error instanceof TeamError) notFound();
    console.error(JSON.stringify({ event: 'team_report_failed', error: String(error) }));
  }
  if (!loaded)
    return (
      <Screen title="Event report">
        <div className={styles.emptyWork} role="alert">
          <p>Couldn&rsquo;t load</p>
          {/* A full load, not a cached one. */}
          <a href={`/events/team/${id}`} className={styles.captureEvent}>
            Try again
          </a>
        </div>
      </Screen>
    );

  const [report, events] = loaded;
  return (
    <Screen
      title={<bdi>{report.name}</bdi>}
      meta={report.date ? formatEventDate(report.date) : undefined}
      action={events.length > 1 ? <EventSwitch id={id} events={events} /> : undefined}
    >
      <Report id={id} report={report} />
    </Screen>
  );
}

function Screen({
  children,
  ...header
}: { children: React.ReactNode } & Omit<Parameters<typeof ScreenHeader>[0], 'back'>) {
  return (
    <PageSlide>
      <div className={styles.eventsScreen}>
        <ScreenHeader back={{ href: '/events', label: 'Events' }} {...header} />
        {children}
      </div>
    </PageSlide>
  );
}

function Report({ id, report }: { id: string; report: TeamReport }) {
  const { numbers, needs } = report;
  const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;
  const hand = [
    needs.noContact ? `${people(needs.noContact)} with no contact details` : null,
    needs.waiting
      ? `${needs.waiting} ${needs.waiting === 1 ? 'draft' : 'drafts'} waiting for a rep's OK`
      : null,
    ...needs.mailboxOff.map((name) => `${name}'s mailbox is disconnected`),
  ].filter((line) => line !== null);

  return (
    <>
      {numbers.met ? (
        <>
          <dl className={`${styles.workCard} ${styles.workStats}`}>
            {reportStats(report).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <ReportNote report={report} className="text-ink-2 px-1 text-[13px]" />
        </>
      ) : (
        <p className={styles.emptyWork}>No one saved yet</p>
      )}

      {/* Keyed on the cost, so saving one folds the form away. */}
      <details key={`${report.cost}${report.currency}`} className={styles.folded}>
        <summary>
          Stand cost
          <strong className="flex-1 text-end">
            {report.cost ? money(report.cost, report.currency) : 'Add'}
          </strong>
        </summary>
        <div className={styles.foldedBody}>
          <CostForm id={id} cost={report.cost} currency={report.currency} />
        </div>
      </details>
      <div className={`${styles.workCard} px-3`}>
        <p className={styles.workRow}>
          <span>Cost per booked meeting</span>
          <strong>
            {report.costPerMeeting ?? (
              <>
                <span aria-hidden="true">–</span>
                <span className="sr-only">Not known yet</span>
              </>
            )}
          </strong>
        </p>
      </div>

      {hand.length ? (
        <section className={styles.resultsGroup}>
          <h2 className={styles.label}>Needs a hand</h2>
          <div className={styles.workCard}>
            <ul>
              {hand.map((line, index) => (
                <li key={index} className={styles.workRow}>
                  <span>
                    <bdi>{line}</bdi>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {report.topics.length || report.otherTopics ? (
        <section className={styles.resultsGroup}>
          <h2 className={styles.label}>What they asked about</h2>
          <div className={styles.workCard}>
            <TopicCounts
              topics={report.topics}
              other={report.otherTopics}
              rowClassName={styles.workRow}
            />
          </div>
        </section>
      ) : null}

      <section className={styles.resultsGroup}>
        <h2 className={styles.label}>Team</h2>
        <div className={styles.workCard}>
          <ul>
            {report.members.map((member) => (
              <li key={member.id} className={styles.workRow}>
                <span>
                  <bdi>{member.name}</bdi>
                  {member.left ? ' (left)' : ''}
                  <small>
                    {member.met} met · {member.reach} can reach · {member.booked} booked
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {numbers.met || report.links ? (
        <ShareReport id={id} live={report.links} topics={report.shareableTopics} />
      ) : null}
    </>
  );
}
