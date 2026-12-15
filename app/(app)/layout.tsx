import type { Viewport } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Barlow_Condensed, Geist, Geist_Mono } from 'next/font/google';
import { TimezoneSync } from '@/components/timezone-sync';
import { isStaffEmail } from '@/lib/auth/staff-check';
import { getRep, requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { readRepTheme } from './settings/setup-elements';
import { RepNav } from './rep-nav';
import { RepThemeShell } from './rep-theme-shell';
import styles from './signal.module.css';

const geist = Geist({ subsets: ['latin'], variable: '--signal-geist', display: 'swap' });
const mono = Geist_Mono({ subsets: ['latin'], variable: '--signal-mono', display: 'swap' });
const numbers = Barlow_Condensed({
  subsets: ['latin'],
  weight: '800',
  variable: '--signal-numbers',
  display: 'swap',
});

export async function generateViewport(): Promise<Viewport> {
  const theme = await readRepTheme();

  return {
    themeColor:
      theme === 'auto'
        ? [
            { media: '(prefers-color-scheme: dark)', color: '#0b0b0c' },
            { media: '(prefers-color-scheme: light)', color: '#ffffff' },
          ]
        : theme === 'light'
          ? '#ffffff'
          : '#0b0b0c',
  };
}

export default async function AppLayout({ children }: LayoutProps<'/'>) {
  if (!(await getRep())) redirect('/sign-in');
  const rep = await requireRep();
  const isStaff = isStaffEmail(rep.confirmedEmail, env.STAFF_EMAILS);
  const theme = await readRepTheme();

  return (
    <RepThemeShell
      initialTheme={theme}
      className={`${styles.shell} ${geist.variable} ${mono.variable} ${numbers.variable}`}
    >
      <TimezoneSync />
      {isStaff ? (
        <header data-app-chrome className={styles.staffHeader}>
          <Link href="/ops">Operator console</Link>
        </header>
      ) : null}
      <main className={styles.main}>{children}</main>
      <RepNav />
    </RepThemeShell>
  );
}
