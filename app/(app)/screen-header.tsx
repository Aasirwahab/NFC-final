import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './signal.module.css';

export function RepBack({
  href,
  label,
}: {
  href: '/dashboard' | '/settings' | '/settings/privacy' | '/events';
  label: string;
}) {
  return (
    <Link
      href={href}
      className={styles.roundControl}
      aria-label={`Back to ${label}`}
      transitionTypes={['nav-back']}
    >
      <ChevronLeft size={24} aria-hidden="true" />
    </Link>
  );
}

export function ScreenHeader({
  back,
  title,
  meta,
  action,
}: {
  back: Parameters<typeof RepBack>[0];
  title: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className={styles.screenHeader} data-screen-header>
      <RepBack {...back} />
      <div>
        <h1>{title}</h1>
        {meta ? <small>{meta}</small> : null}
      </div>
      {action}
    </header>
  );
}
