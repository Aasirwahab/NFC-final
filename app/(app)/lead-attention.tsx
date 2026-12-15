import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { peopleHref } from '@/lib/rep/board';
import type { leadAttentionCounts } from '@/lib/rep/events';
import styles from './signal.module.css';

export function LeadAttention({
  eventId,
  counts,
}: {
  eventId?: string;
  counts: ReturnType<typeof leadAttentionCounts>;
}) {
  const reasons = [
    [Math.max(0, counts.review), 'review note'],
    [Math.max(0, counts.missing), 'missing note'],
    [Math.max(0, counts.safe), 'draft'],
    [Math.max(0, counts.booked), 'booked lead'],
  ] as const;
  const total = reasons.reduce((sum, [count]) => sum + count, 0);
  if (!total) return null;

  const breakdown = reasons
    .flatMap(([count, label]) => (count ? [`${count} ${label}${count === 1 ? '' : 's'}`] : []))
    .join(' · ');

  return (
    <Link className={`${styles.toFix} ${styles.attention}`} href={peopleHref(eventId, 'needs-you')}>
      <span className={styles.checkBadge}>{total} to fix</span>
      <span className={styles.attentionReasons}>{breakdown}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}
