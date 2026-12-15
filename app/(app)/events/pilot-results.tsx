import { ChevronDown } from 'lucide-react';
import { percent, type EventResults } from '@/lib/domain/event-results';
import styles from '../signal.module.css';

/** The pilot diagnostics for one event, closed until the rep opens them. */
export function PilotResults({ results: r }: { results: EventResults }) {
  return (
    <details className={`${styles.tile} ${styles.pilot}`}>
      <summary className={styles.label}>
        <span>03 Pilot results</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {r.registered === 0 ? (
        <p className="text-ink-2 mt-2 text-sm">
          No cards registered to this event yet. Results appear here as soon as cards are registered
          and opened.
        </p>
      ) : (
        <>
          <Section title="How they opened it">
            <Stat label="Tapped (NFC) or link" value={r.openedByNfc} of={r.opened} />
            <Stat label="Scanned the QR" value={r.openedByQr} of={r.opened} />
            <Stat label="Typical time to open" text={hours(r.medianHoursToOpen)} />
          </Section>

          <Section title="Your side">
            <Stat label="Details added" value={r.detailsAdded} of={r.registered} />
            <Stat label="Typical time to add details" text={hours(r.medianHoursToDetails)} />
            <Stat label="Pitches rated good" value={r.ratedUp} of={r.ratedUp + r.ratedDown} />
          </Section>

          <Section title="Research">
            <Stat label="Site you gave or confirmed" value={r.research.website} />
            <Stat label="From their work email" value={r.research.email} />
            <Stat label="Guessed, not confirmed" value={r.research.guess} />
            <Stat label="No site found" value={r.research.none} />
          </Section>

          <Section title="Engagement">
            <Stat label="Clicked book" value={r.clickedBook} />
            <Stat label="Asked the assistant" value={r.chatUsed} of={r.opened} />
            <Stat label="Tapped LinkedIn" value={r.linkedinClicks} of={r.opened} />
          </Section>

          {r.released + r.voided > 0 ? (
            <p className="text-ink-3 mt-4 text-[13px]">
              Not counted above: {r.released} released for another event, {r.voided} voided.
            </p>
          ) : null}
        </>
      )}
    </details>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-3">
      <h3 className={styles.label}>{title}</h3>
      <dl className="border-line mt-2 divide-y rounded-xl border">{children}</dl>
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
    <div className="border-line flex items-baseline justify-between gap-3 px-3.5 py-2.5">
      <dt className="text-ink-2">{label}</dt>
      <dd className="text-ink font-medium tabular-nums">
        {text ?? value}
        {share !== null ? <span className="text-ink-3 ml-1.5 text-[12px]">{share}%</span> : null}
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
