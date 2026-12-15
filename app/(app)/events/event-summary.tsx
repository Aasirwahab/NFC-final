import { percent } from '@/lib/domain/event-results';
import { eventPhases, type eventCounts, type eventPhase } from '@/lib/rep/events';
import styles from '../signal.module.css';

export function EventPhaseBar({ phase }: { phase: ReturnType<typeof eventPhase> }) {
  if (!phase) return null;
  const current = eventPhases.indexOf(phase);

  return (
    <ol className={styles.phaseBar} aria-label="Event phase">
      {eventPhases.map((step, index) => (
        <li
          key={step}
          className={styles.label}
          data-reached={index <= current}
          data-live={phase === 'Live' && step === phase}
          aria-current={step === phase ? 'step' : undefined}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}

export function EventCounts({ counts }: { counts: ReturnType<typeof eventCounts> }) {
  const steps = [
    { label: 'Met', value: counts.met },
    { label: 'Viewed', value: counts.viewed },
    { label: 'Booked', value: counts.booked },
  ];
  return (
    <dl className={styles.eventCounts}>
      {steps.map(({ label, value }) => {
        const share = percent(value, counts.met);
        return (
          <div key={label}>
            <dt className={styles.label}>{label}</dt>
            <dd className={styles.number}>{value}</dd>
            {label !== 'Met' && share !== null && value > 0 ? (
              <dd className={styles.label}>{share}%</dd>
            ) : null}
          </div>
        );
      })}
    </dl>
  );
}
