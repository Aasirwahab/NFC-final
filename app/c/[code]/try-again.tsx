'use client';

import styles from '@/app/ui-slice.module.css';

/** Reloads the page: the database may be back by now. A real button, 54px tall. */
export function TryAgain() {
  return (
    <button type="button" className={styles.primaryAction} onClick={() => window.location.reload()}>
      Try again
    </button>
  );
}
