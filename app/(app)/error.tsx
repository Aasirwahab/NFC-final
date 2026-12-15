'use client';

import { Button } from '@/components/ui/button';

export default function AppError({ retry }: { retry: () => void }) {
  return (
    <section className="space-y-3">
      <h1 className="text-lg font-semibold" role="alert">
        This page could not load.
      </h1>
      <Button type="button" onClick={retry}>
        Try again
      </Button>
    </section>
  );
}
