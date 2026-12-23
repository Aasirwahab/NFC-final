import Link from 'next/link';
import { SlidersHorizontal } from 'lucide-react';
import styles from './signal.module.css';

export function SetupButton({ warnings = [] }: { warnings?: string[] }) {
  return (
    <Link
      href="/settings"
      className={styles.roundControl}
      aria-label={['Setup', ...warnings].join('. ')}
      transitionTypes={['nav-forward']}
    >
      <SlidersHorizontal size={20} aria-hidden="true" />
      {warnings.length ? <span className={styles.setupDot} aria-hidden="true" /> : null}
    </Link>
  );
}

export { RepBack } from './screen-header';
