'use client';

import { useLayoutEffect, useState } from 'react';
import { DotNumber } from '../events/event-detail';

const KEY = 'insignar:waiting';

/** Starts from the count the rep last saw, then switches the dots to today's. */
export function LiveCount({ value }: { value: number }) {
  const [shown, show] = useState(value);
  useLayoutEffect(() => {
    let last = value;
    try {
      last = Number(sessionStorage.getItem(KEY) ?? value);
      sessionStorage.setItem(KEY, String(value));
    } catch {}
    const before = requestAnimationFrame(() => show(last));
    const after = setTimeout(() => show(value), 250);
    return () => {
      cancelAnimationFrame(before);
      clearTimeout(after);
    };
  }, [value]);
  return <DotNumber value={shown} minimumDigits={1} allCells />;
}
