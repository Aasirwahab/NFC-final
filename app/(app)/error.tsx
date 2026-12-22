'use client';

import styles from './signal.module.css';
import { Button } from '@/components/ui/button';

export default function AppError({ retry }: { retry: () => void }) {
  return (
    <section className={`${styles.tile} space-y-3`}>
      <h1 className="text-crit text-lg font-semibold" role="alert">
        This page could not load.
      </h1>
      <Button type="button" onClick={retry}>
        Try again
      </Button>
    </section>
  );
}
