import { cookies } from 'next/headers';
import { RepBack } from '../rep-header-actions';
import { parseRepTheme, REP_THEME_COOKIE } from '@/lib/rep/theme';
import styles from '../signal.module.css';

export { ThemePicker as Appearance } from './theme-picker';

export function SetupHeading({ children }: { children: React.ReactNode }) {
  return (
    <header className={styles.headingStart}>
      <RepBack href="/settings" label="Setup" />
      <h1 className={styles.screenTitle}>{children}</h1>
    </header>
  );
}

export function PortfolioRing({ kept, total }: { kept: number; total: number }) {
  return (
    <span className={styles.portfolioRing} aria-hidden="true">
      <svg viewBox="0 0 80 80">
        {Array.from({ length: total }, (_, index) => (
          <circle
            key={index}
            cx="40"
            cy="40"
            r="35"
            pathLength="100"
            strokeDasharray={`${100 / total - 2} 100`}
            transform={`rotate(${(360 * index) / total - 90} 40 40)`}
            className={index < kept ? styles.ringDone : undefined}
          />
        ))}
      </svg>
      <span className={styles.number}>
        {kept}/{total}
      </span>
    </span>
  );
}

export async function readRepTheme() {
  return parseRepTheme((await cookies()).get(REP_THEME_COOKIE)?.value);
}
