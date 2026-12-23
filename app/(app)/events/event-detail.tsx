import type { CSSProperties } from 'react';
import { hourLabel, slotText, type HourSlot } from '@/lib/rep/event-detail';
import styles from '../signal.module.css';

/** A 3 x 5 dot grid per digit: 1 is a lit dot. */
const DIGITS = [
  '111101101101111',
  '010110010010111',
  '111001111100111',
  '111001111001111',
  '101101111001001',
  '111100111001111',
  '111100111101111',
  '111001001001001',
  '111101111101111',
  '111101111001111',
];

/** The count as dot-matrix digits (at least two, "08"), readable as plain text. */
export function DotNumber({
  value,
  minimumDigits = 2,
  allCells = false,
}: {
  value: number;
  minimumDigits?: number;
  /** Draw unlit cells too, so a change switches dots instead of swapping the number. */
  allCells?: boolean;
}) {
  const digits = String(Math.max(0, Math.trunc(value))).padStart(minimumDigits, '0');
  return (
    <svg
      className={styles.dotNumber}
      viewBox={`0 0 ${digits.length * 4 - 1} 5`}
      role="img"
      aria-label={String(value)}
    >
      {[...digits].flatMap((digit, index) =>
        [...(DIGITS[Number(digit)] ?? '')].flatMap((on, cell) =>
          on === '1' || allCells ? (
            <rect
              key={`${index}-${cell}`}
              data-off={on === '1' ? undefined : ''}
              x={index * 4 + (cell % 3)}
              y={Math.floor(cell / 3)}
              width="0.86"
              height="0.86"
              rx="0.43"
            />
          ) : (
            []
          ),
        ),
      )}
    </svg>
  );
}

/**
 * The by-hour dot chart: one column per hour (per two hours when there are more than 12). The
 * dots and the axis share one plot width, so the end label sits under the last column. The
 * counts are also its text.
 */
export function HourlyDots({ slots }: { slots: HourSlot[] }) {
  const [first] = slots;
  const last = slots.at(-1);
  if (!first || !last) return null;
  const peak = Math.max(5, ...slots.map(({ count }) => count));
  const summary = slots.flatMap((slot) => (slot.count ? [slotText(slot)] : [])).join('; ');
  const now = last.current ? ` Now ${hourLabel(last.endHour)}.` : '';
  const endLabel = last.current ? 'Now' : String(last.endHour).padStart(2, '0');

  return (
    <figure
      className={styles.chart}
      style={{ '--cols': String(slots.length) } as CSSProperties}
      aria-label={`${first.span === 2 ? 'By 2 hours' : 'By hour'}. ${summary || 'Nobody met yet'}.${now}`}
    >
      <div className={styles.plot}>
        <svg viewBox={`0 0 ${slots.length * 6} 40`} aria-hidden="true">
          {slots.map((slot, index) => (
            <g key={index} data-current={slot.current}>
              <circle
                className={styles.hourTick}
                cx={index * 6 + 3}
                cy="37"
                r={slot.current ? 2.4 : 1.2}
              />
              {Array.from(
                { length: slot.count ? Math.ceil((slot.count * 5) / peak) : 0 },
                (_, level) => (
                  <circle key={level} cx={index * 6 + 3} cy={30 - level * 6} r="2.2" />
                ),
              )}
            </g>
          ))}
        </svg>
        <div className={`${styles.chartAxis} ${styles.label}`} aria-hidden="true">
          <span>{String(first.hour).padStart(2, '0')}</span>
          <span>{endLabel}</span>
        </div>
      </div>
    </figure>
  );
}

/**
 * Met, Live, Viewed, Booked as bars of people. Booked is the success colour. A zero is a
 * short baseline, never an empty full-height track.
 */
export function FunnelBars({
  steps,
}: {
  steps: { label: string; value: number; booked?: boolean }[];
}) {
  const most = Math.max(1, ...steps.map(({ value }) => value));
  return (
    <ul className={styles.funnelBars}>
      {steps.map(({ label, value, booked }) => (
        <li key={label}>
          <span
            className={styles.funnelTrack}
            data-booked={booked && value > 0}
            data-zero={value === 0}
            aria-hidden="true"
          >
            <span style={{ height: `${(value / most) * 100}%` }} />
          </span>
          <span className={styles.number}>{value}</span>
          <span className={styles.label}>{label}</span>
        </li>
      ))}
    </ul>
  );
}
