import type { ReactNode } from 'react';
import s from './session.module.css';

const TICK = [
  [0, 4],
  [2, 6],
  [4, 8],
  [6, 6],
  [8, 4],
  [10, 2],
  [12, 0],
];

/** The label gives way to a dot tick for a moment after a save; the button stays usable. */
export function SaveLabel({ saved, children }: { saved?: string; children: ReactNode }) {
  return (
    <span className={s.saveLabel}>
      <span key={saved}>{children}</span>
      {saved ? (
        <svg key={`tick-${saved}`} viewBox="-2 -2 16 12" aria-hidden="true">
          {TICK.map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="1.2" />
          ))}
        </svg>
      ) : null}
    </span>
  );
}
