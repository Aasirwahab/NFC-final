import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import styles from '../signal.module.css';

export function SettingsRow({
  href,
  title,
  subtitle,
  warning,
  face,
}: {
  face?: React.ReactNode;
  href: string;
  title: string;
  subtitle: string;
  warning?: string;
}) {
  return (
    <Link href={href} className={styles.settingsRow} transitionTypes={['nav-forward']}>
      {face}
      <span>
        {title}
        <small>
          {warning ? (
            <>
              <i className={styles.queueDot} aria-hidden="true" /> {warning}
            </>
          ) : (
            subtitle
          )}
        </small>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}
