'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CalendarDays, CircleCheckBig, SlidersHorizontal, Users } from 'lucide-react';
import { DOCK_PATHS, DOCK_SLOT } from './dock-slot';
import styles from './signal.module.css';

export const tabs = [
  { href: '/dashboard', label: 'Today', Icon: CircleCheckBig },
  { href: '/people', label: 'People', Icon: Users },
  { href: '/events', label: 'Events', Icon: CalendarDays },
  { href: '/settings', label: 'Setup', Icon: SlidersHorizontal },
];

export function RepNav() {
  const pathname = usePathname();
  if (pathname.startsWith('/sessions/')) return null;

  return (
    <footer data-app-chrome className={styles.dock}>
      {DOCK_PATHS.includes(pathname) ? <div id={DOCK_SLOT} /> : null}
      <nav aria-label="Main" className={styles.tabs}>
        {tabs.map(({ href, label, Icon }) => {
          const selected =
            pathname === href ||
            pathname.startsWith(`${href}/`) ||
            (href === '/settings' && pathname === '/cards');
          return (
            <Link key={href} href={href} aria-current={selected ? 'page' : undefined}>
              <Icon size={20} aria-hidden="true" /> {label}
            </Link>
          );
        })}
      </nav>
    </footer>
  );
}
