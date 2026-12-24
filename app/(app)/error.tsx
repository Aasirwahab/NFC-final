'use client';

import { useEffect } from 'react';
import { reportBrowserCrash } from '@/lib/http/browser-crash';
import styles from './signal.module.css';
import { Button } from '@/components/ui/button';

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    void reportBrowserCrash(error);
  }, [error]);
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
