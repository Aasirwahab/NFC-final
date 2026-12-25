'use client';

import { useRouter } from 'next/navigation';
import type { TeamEvent } from '@/lib/db/team';
import { formatEventDate } from '@/lib/rep/events';
import styles from '../../../signal.module.css';

/** The phone's own picker, laid over a small pill. */
export function EventSwitch({ id, events }: { id: string; events: TeamEvent[] }) {
  const router = useRouter();
  return (
    <span className={`${styles.roundPill} ${styles.pillSelect}`}>
      <span aria-hidden="true">Switch</span>
      <select
        aria-label="Switch event"
        value={id}
        onChange={(event) => router.push(`/events/team/${event.target.value}`)}
      >
        {events.map((event) => (
          <option key={event.id} value={event.id}>
            {event.date ? `${event.name} · ${formatEventDate(event.date)}` : event.name}
          </option>
        ))}
      </select>
    </span>
  );
}
