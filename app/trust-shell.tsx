import type { ReactNode } from 'react';
import { Space_Grotesk } from 'next/font/google';
import Link from 'next/link';
import { Wordmark } from '@/components/brand';
import styles from './trust.module.css';

const grotesk = Space_Grotesk({ subsets: ['latin'], variable: '--font-trust', display: 'swap' });

export const trustViewport = { themeColor: '#f3f3f1' };
export const trustLinks = [
  { href: '/help', label: 'Help' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
];

export function TrustShell({
  children,
  wide = false,
  headerLink,
  footerLinks = trustLinks,
}: {
  children: ReactNode;
  wide?: boolean;
  headerLink?: ReactNode;
  footerLinks?: { href: string; label: string }[];
}) {
  return (
    <div className={`${styles.shell} ${grotesk.variable} ${wide ? styles.wide : ''}`}>
      <header className={styles.header}>
        {/* Load a new document so the home page gets its own Permissions-Policy. */}
        <a href="/" className={styles.home}>
          <Wordmark />
        </a>
        {headerLink}
      </header>
      <main className={styles.main}>{children}</main>
      <footer className={styles.footer}>
        <nav aria-label="About INSIGNAR">
          {footerLinks.map(({ href, label }) => (
            <Link key={href} href={href}>
              {label}
            </Link>
          ))}
        </nav>
      </footer>
    </div>
  );
}
