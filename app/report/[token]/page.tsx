import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { TrustCard } from '@/app/trust-card';
import { ReportNote, reportStats, TopicCounts } from '@/components/report-numbers';
import { isToken, openSharedReport } from '@/lib/db/team';
import type { SharedReport } from '@/lib/domain/team-report';
import { env } from '@/lib/env';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * A manager's report for someone without an account: totals, and topics if the manager chose to. An unknown, turned
 * off or expired link is the same 404, and so is every link while either teams switch is off.
 */
export default async function SharedReportPage({ params }: PageProps<'/report/[token]'>) {
  if (!env.TEAMS_ENABLED) notFound();
  const { token } = await params;
  if (!isToken(token)) notFound();
  const limit = await checkRateLimit('sharedReport', clientIp(await headers()));
  if (!limit.allowed) return <TrustCard title="Try again in a minute">{null}</TrustCard>;

  let report: SharedReport | null = null;
  let failed = false;
  try {
    report = await openSharedReport(token);
  } catch (error) {
    failed = true;
    console.error(JSON.stringify({ event: 'shared_report_failed', error: String(error) }));
  }
  if (failed)
    return (
      <TrustCard title="Couldn’t load">
        <a href={`/report/${token}`} className="inline-flex min-h-11 items-center underline">
          Try again
        </a>
      </TrustCard>
    );
  if (!report) notFound();

  const dash = (
    <>
      <span aria-hidden="true">–</span>
      <span className="sr-only">Not known yet</span>
    </>
  );
  return (
    <TrustCard title={report.name} description="Event report">
      {report.numbers.met ? (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            {reportStats(report).map(([label, value]) => (
              <div key={label} className="flex flex-col-reverse">
                <dt className="text-ink-2 text-sm">{label}</dt>
                <dd className="text-3xl font-bold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <ReportNote report={report} className="text-ink-2 text-sm" />
          <dl className="border-line flex justify-between gap-3 border-t pt-3">
            <dt>Cost per booked meeting</dt>
            <dd className="font-bold">{report.costPerMeeting ?? dash}</dd>
          </dl>
          {report.topics.length ? (
            <section className="border-line border-t pt-3">
              <h2 className="font-bold">What they asked about</h2>
              <TopicCounts
                topics={report.topics}
                rowClassName="flex min-w-0 justify-between gap-3 py-1"
              />
            </section>
          ) : null}
        </>
      ) : (
        <p>No one saved yet</p>
      )}
    </TrustCard>
  );
}
