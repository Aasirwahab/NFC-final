import * as React from 'react';

/** Next's bundled React has ViewTransition; the plain package used by tests does not. */
const Transition = (
  React as unknown as { ViewTransition?: React.ComponentType<Record<string, unknown>> }
)['ViewTransition'];

const slide = { 'nav-forward': 'nav-forward', 'nav-back': 'nav-back', default: 'none' };

export function PageSlide({ children }: { children: React.ReactNode }) {
  return Transition ? (
    <Transition enter={slide} exit={slide} default="none">
      {children}
    </Transition>
  ) : (
    children
  );
}
