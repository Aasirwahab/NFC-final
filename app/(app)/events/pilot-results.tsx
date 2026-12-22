import { percent, type EventResults } from '@/lib/domain/event-results';
import styles from '../signal.module.css';

export function PilotResults({ results: r }: { results: EventResults }) {
  if (r.registered === 0) {
    return <p className={styles.eventReadiness}>No cards registered to this event yet.</p>;
  }

  return (
    <>
      <Section title="Engagement">
        <Stat label="Clicked book" value={r.clickedBook} />
        <Stat label="Tapped LinkedIn" value={r.linkedinClicks} of={r.opened} />
        <Stat label="Details added" value={r.detailsAdded} of={r.registered} />
        <Stat label="Asked the assistant" value={r.chatUsed} of={r.opened} />
      </Section>

      <Section title="How they opened it">
        <Stat label="Tapped card or link" value={r.openedByNfc} of={r.opened} />
        <Stat label="Scanned the QR" value={r.openedByQr} of={r.opened} />
      </Section>

      <Section title="Research and your side">
        <Stat label="Site you gave or confirmed" value={r.research.website} />
        <Stat label="Pitches rated good" value={r.ratedUp} of={r.ratedUp + r.ratedDown} />
        <Stat label="Typical time to open" text={hours(r.medianHoursToOpen)} />
      </Section>

      <details className={styles.folded}>
        <summary>More results</summary>
        <dl className={styles.foldedBody}>
          <Stat label="Typical time to add details" text={hours(r.medianHoursToDetails)} />
          <Stat label="Site from their work email" value={r.research.email} />
          <Stat label="Site guessed, not confirmed" value={r.research.guess} />
          <Stat label="No site found" value={r.research.none} />
          {r.released > 0 ? <Stat label="Released for another event" value={r.released} /> : null}
          {r.voided > 0 ? <Stat label="Voided" value={r.voided} /> : null}
        </dl>
      </details>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.resultsGroup}>
      <h2 className={styles.label}>{title}</h2>
      <dl className={styles.eventWorkCard}>{children}</dl>
    </section>
  );
}

function Stat({
  label,
  value,
  of,
  text,
}: {
  label: string;
  value?: number;
  of?: number;
  text?: string;
}) {
  const share = value !== undefined && of !== undefined ? percent(value, of) : null;
  return (
    <div className={styles.workRow}>
      <dt>{label}</dt>
      <dd className="font-semibold tabular-nums" title={share === null ? undefined : `${share}%`}>
        {text ?? value}
      </dd>
    </div>
  );
}

function hours(value: number | null): string {
  if (value === null) return '—';
  if (value < 1) return `${Math.max(1, Math.round(value * 60))} min`;
  if (value < 48) return `${Math.round(value)} h`;
  return `${Math.round(value / 24)} days`;
}
