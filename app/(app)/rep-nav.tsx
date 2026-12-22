'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { House, Users } from 'lucide-react';
import { DockActions } from './dock-actions';
import styles from './signal.module.css';

export const tabs = [
  { href: '/dashboard', label: 'Today', Icon: House },
  { href: '/people', label: 'People', Icon: Users },
] as const;

export function RepNav() {
  const pathname = usePathname();
  if (pathname.startsWith('/sessions/')) return null;

  function tab({ href, label, Icon }: (typeof tabs)[number]) {
    const selected = pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link href={href} aria-current={selected ? 'page' : undefined}>
        <Icon size={20} aria-hidden="true" />
        {label}
      </Link>
    );
  }

  return (
    <footer data-app-chrome className={styles.dock}>
      <DockActions>
        {(button) => (
          <nav aria-label="Main" className={styles.tabs}>
            {tab(tabs[0])}
            {button}
            {tab(tabs[1])}
          </nav>
        )}
      </DockActions>
    </footer>
  );
}
