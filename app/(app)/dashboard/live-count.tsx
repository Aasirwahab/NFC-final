'use client';

import { useEffect, useState } from 'react';
import styles from '../signal.module.css';

const KEY = 'insignar:waiting:';

// Five by seven, one row per group.
const FONT = [
  '01110 10001 10011 10101 11001 10001 01110',
  '00100 01100 00100 00100 00100 00100 01110',
  '01110 10001 00001 00010 00100 01000 11111',
  '11110 00001 00001 01110 00001 00001 11110',
  '00010 00110 01010 10010 11111 00010 00010',
  '11111 10000 11110 00001 00001 10001 01110',
  '00110 01000 10000 11110 10001 10001 01110',
  '11111 00001 00010 00100 01000 01000 01000',
  '01110 10001 10001 01110 10001 10001 01110',
  '01110 10001 10001 01111 00001 00010 01100',
].map((digit) => digit.replaceAll(' ', ''));

/** The count last seen for this event, or today's if nothing usable was kept. */
export function lastSeen(saved: string | null, value: number): number {
  return saved && /^\d{1,4}$/.test(saved) ? Number(saved) : value;
}

/** Starts from the count the rep last saw, then switches the dots to today's. */
export function LiveCount({ value, scope = '' }: { value: number; scope?: string }) {
  const [shown, show] = useState(value);
  useEffect(() => {
    let last = value;
    try {
      last = lastSeen(sessionStorage.getItem(KEY + scope), value);
      sessionStorage.setItem(KEY + scope, String(value));
    } catch {}
    const before = requestAnimationFrame(() => show(last));
    const after = setTimeout(() => show(value), 250);
    return () => {
      cancelAnimationFrame(before);
      clearTimeout(after);
    };
  }, [value, scope]);
  const digits = String(Math.max(0, Math.trunc(shown)));
  return (
    <svg
      className={styles.countDots}
      viewBox={`0 0 ${digits.length * 60 - 10} 70`}
      role="img"
      aria-label={String(value)}
    >
      {[...digits].flatMap((digit, place) =>
        [...FONT[Number(digit)]!].map((on, cell) => (
          <circle
            key={`${place}-${cell}`}
            data-on={on === '1' || undefined}
            cx={place * 60 + (cell % 5) * 10 + 5}
            cy={Math.floor(cell / 5) * 10 + 5}
            r="4.2"
          />
        )),
      )}
    </svg>
  );
}
