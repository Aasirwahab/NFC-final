import type { SharedReport } from '@/lib/domain/team-report';

/** The parts a manager's report and its shared page have in common, so the two cannot differ. */

export function reportStats({ numbers }: Pick<SharedReport, 'numbers'>): [string, number][] {
  return [
    ['Met', numbers.met],
    ['Can reach', numbers.reach],
    ['Followed up', numbers.sent],
    ['Booked', numbers.booked],
  ];
}

/** "Early numbers" while a handful of people could swing everything, and how Booked is counted. */
export function ReportNote({
  report,
  className,
}: {
  report: Pick<SharedReport, 'numbers'>;
  className?: string;
}) {
  return (
    <p className={className}>
      {report.numbers.met < 10 ? 'Early numbers. ' : ''}Booked includes meetings reps marked
      themselves.
    </p>
  );
}

export function TopicCounts({
  topics,
  other = 0,
  rowClassName,
}: {
  topics: SharedReport['topics'];
  other?: number;
  rowClassName?: string;
}) {
  return (
    <ul>
      {topics.map(({ name, count }) => (
        <li key={name} className={rowClassName}>
          <span>
            <bdi>{name}</bdi>
          </span>
          <span className="shrink-0 font-bold">{count}</span>
        </li>
      ))}
      {other ? (
        <li className={rowClassName}>
          <span>Something else</span>
          <span className="shrink-0 font-bold">{other}</span>
        </li>
      ) : null}
    </ul>
  );
}
