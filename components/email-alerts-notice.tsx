import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import styles from '@/app/(app)/signal.module.css';
import { emailConfigured } from '@/lib/email/mailer';

/** Shown while no email is configured: alerts never arrive, so Today is the only place leads appear. */
export function EmailAlertsNotice() {
  if (emailConfigured()) return null;
  return (
    <p className="mt-3" role="status">
      <Link href="/settings" className={`${styles.tile} ${styles.rowLink}`}>
        <span>Email alerts off</span>
        <span>
          Setup <ChevronRight size={16} aria-hidden="true" />
        </span>
      </Link>
    </p>
  );
}
