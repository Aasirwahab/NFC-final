'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Wordmark } from '@/components/brand';
import { nav } from '@/app/(landing)/insignar/copy';

const sections = [
  { href: '/#page', label: 'Product' },
  { href: '/#how', label: 'How it works' },
  { href: '/#teams', label: 'For teams' },
  { href: '/#faq', label: 'FAQs' },
];

export function LandingHeader() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open]);

  return (
    <header className="ins ins-top" ref={root}>
      <div className="wrap">
        <Link className="landing-brand" href="/" aria-label={nav.home}>
          <Wordmark />
        </Link>
        <nav className="landing-links" aria-label="Main navigation">
          {sections.map((section) => (
            <a key={section.href} href={section.href}>
              {section.label}
            </a>
          ))}
        </nav>
        <div className="landing-actions">
          <Link href="/sign-in" className="signin">
            {nav.signIn}
          </Link>
          <a className="btn header-pilot" href="/#pilot">
            {nav.pilot}
          </a>
          <button
            ref={toggle}
            className="menu-toggle"
            type="button"
            aria-expanded={open}
            aria-controls="landing-menu"
            aria-label={open ? 'Close navigation' : 'Open navigation'}
            onClick={() => setOpen(!open)}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              {open ? <path d="m6 6 12 12M6 18 18 6" /> : <path d="M4 8h16M4 16h16" />}
            </svg>
          </button>
        </div>
      </div>
      <nav className="landing-menu" id="landing-menu" aria-label="Mobile navigation" hidden={!open}>
        {sections.map((section) => (
          <a key={section.href} href={section.href} onClick={() => setOpen(false)}>
            {section.label}
          </a>
        ))}
        <Link href="/sign-in" onClick={() => setOpen(false)}>
          {nav.signIn}
        </Link>
        <a href="/#pilot" onClick={() => setOpen(false)}>
          {nav.pilot}
        </a>
      </nav>
    </header>
  );
}
