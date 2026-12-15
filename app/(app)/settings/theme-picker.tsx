'use client';

import { useId } from 'react';
import { REP_THEMES } from '@/lib/rep/theme';
import { useRepTheme } from '../rep-theme-shell';
import styles from '../signal.module.css';

export function ThemePicker() {
  const { theme, selectTheme } = useRepTheme();
  const headingId = useId();

  return (
    <section className={`${styles.tile} grid gap-2`} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.label}>
        Appearance
      </h2>
      <div className={styles.themeOptions} role="group" aria-labelledby={headingId}>
        {REP_THEMES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={theme === option}
            onClick={() => selectTheme(option)}
          >
            {option}
          </button>
        ))}
      </div>
    </section>
  );
}
