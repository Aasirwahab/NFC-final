import { PhoneShell } from './phone-shell';
import type { Viewport } from 'next';
import { redirect } from 'next/navigation';
import { Space_Grotesk, Space_Mono } from 'next/font/google';
import { TimezoneSync } from '@/components/timezone-sync';
import { listPlaybookProblems } from '@/lib/db/rep';
import { getRep, requireRep } from '@/lib/db/server';
import { readRepTheme } from './settings/setup-elements';
import { RepNav } from './rep-nav';
import { Touch } from './touch';
import { RepThemeShell } from './rep-theme-shell';
import styles from './signal.module.css';
import './transitions.css';

const grotesk = Space_Grotesk({ subsets: ['latin'], variable: '--signal-geist', display: 'swap' });
const mono = Space_Mono({
  subsets: ['latin'],
  weight: ['400', '700'],
  variable: '--signal-mono',
  display: 'swap',
});

export async function generateViewport(): Promise<Viewport> {
  const theme = await readRepTheme();

  return {
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover',
    interactiveWidget: 'resizes-content',
    themeColor:
      theme === 'auto'
        ? [
            { media: '(prefers-color-scheme: dark)', color: '#0e0f11' },
            { media: '(prefers-color-scheme: light)', color: '#f3f3f1' },
          ]
        : theme === 'light'
          ? '#f3f3f1'
          : '#0e0f11',
  };
}

export default async function AppLayout({ children }: LayoutProps<'/'>) {
  if (!(await getRep())) redirect('/sign-in');
  const rep = await requireRep();
  const [theme, topics] = await Promise.all([readRepTheme(), listPlaybookProblems(rep.userId)]);

  return (
    <RepThemeShell
      initialTheme={theme}
      className={`${styles.shell} ${grotesk.variable} ${mono.variable}`}
    >
      <PhoneShell key={rep.userId} owner={rep.userId} topics={topics}>
        <TimezoneSync />
        <main className={styles.main}>{children}</main>
        <RepNav />
        <Touch />
      </PhoneShell>
    </RepThemeShell>
  );
}
