import Link from 'next/link';
import { ChevronLeft, SlidersHorizontal } from 'lucide-react';
import styles from './signal.module.css';

export function SetupButton({ warnings = [] }: { warnings?: string[] }) {
  return (
    <Link
      href="/settings"
      className={styles.roundControl}
      aria-label={['Setup', ...warnings].join('. ')}
    >
      <SlidersHorizontal size={21} aria-hidden="true" />
      {warnings.length ? <span className={styles.setupDot} aria-hidden="true" /> : null}
    </Link>
  );
}

export function RepBack({
  href,
  label,
}: {
  href: '/dashboard' | '/settings' | '/events';
  label: string;
}) {
  return (
    <Link href={href} className={styles.roundControl} aria-label={`Back to ${label}`}>
      <ChevronLeft size={20} aria-hidden="true" />
    </Link>
  );
}
