'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export function LandingReveals({
  children,
  as: Element = 'div',
  className = 'ins',
}: {
  children: ReactNode;
  as?: 'div' | 'footer';
  className?: string;
}) {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!root.current || !('IntersectionObserver' in window)) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.setAttribute('data-entered', '');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -12% 0px' },
    );
    root.current.querySelectorAll('[data-reveal]').forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, []);

  return (
    <Element
      ref={(element: HTMLElement | null) => {
        root.current = element;
      }}
      className={className}
      data-m="pre"
    >
      {children}
    </Element>
  );
}
