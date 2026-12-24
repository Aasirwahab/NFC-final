'use client';

import { useEffect, useRef, type ReactNode } from 'react';

function findFragment(root: HTMLElement | null, hash: string) {
  if (!hash || !root) return;

  let id: string;
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return;
  }

  const target = document.getElementById(id);
  const panel = target?.closest('details');
  if (!target || !panel || !root.contains(panel)) return;
  return { target, panel };
}

function revealFragment({ target, panel }: { target: HTMLElement; panel: HTMLDetailsElement }) {
  // A panel inside another panel: both have to open.
  for (
    let outer: HTMLDetailsElement | null = panel;
    outer;
    outer = outer.parentElement?.closest('details') ?? null
  )
    outer.open = true;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
}

export function PortfolioFragments({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const revealCurrent = () => {
      const fragment = findFragment(root.current, window.location.hash);
      if (fragment) revealFragment(fragment);
    };
    revealCurrent();
    window.addEventListener('hashchange', revealCurrent);
    return () => window.removeEventListener('hashchange', revealCurrent);
  }, []);

  return (
    <div
      ref={root}
      className={className}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
        const hash = link?.getAttribute('href');
        if (!hash) return;
        const fragment = findFragment(root.current, hash);
        if (!fragment) return;

        event.preventDefault();
        if (hash !== window.location.hash) window.history.replaceState(null, '', hash);
        revealFragment(fragment);
      }}
    >
      {children}
    </div>
  );
}
