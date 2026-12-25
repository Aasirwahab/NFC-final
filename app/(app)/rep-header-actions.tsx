import Link from 'next/link';
import { SlidersHorizontal } from 'lucide-react';
import { RepFace } from './rep-face';
import styles from './signal.module.css';

export function SetupButton({
  warnings = [],
  name,
  photoUrl,
}: {
  warnings?: string[];
  name?: string | null;
  photoUrl?: string | null;
}) {
  return (
    <Link
      href="/settings"
      className={styles.roundControl}
      aria-label={['Setup', ...warnings].join('. ')}
      transitionTypes={['nav-forward']}
    >
      <RepFace
        name={name}
        photoUrl={photoUrl}
        fallback={<SlidersHorizontal size={20} aria-hidden="true" />}
      />
      {warnings.length ? <span className={styles.setupDot} aria-hidden="true" /> : null}
    </Link>
  );
}

export { RepBack } from './screen-header';
