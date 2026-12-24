'use client';

import { lazy, Suspense } from 'react';

/**
 * Blocks that are off by default (lib/landing/page-switches.ts). Loaded on their own, so a
 * phone downloads nothing for them until the switch is on.
 */
const LazyPulse = lazy(() => import('./pulse').then((m) => ({ default: m.Pulse })));
const LazyFeedback = lazy(() =>
  import('./page-feedback').then((m) => ({ default: m.PageFeedback })),
);

export function Pulse(props: { topic: string; first: string }) {
  return (
    <Suspense>
      <LazyPulse {...props} />
    </Suspense>
  );
}

export function PageFeedback(props: { code: string; first: string }) {
  return (
    <Suspense>
      <LazyFeedback {...props} />
    </Suspense>
  );
}
