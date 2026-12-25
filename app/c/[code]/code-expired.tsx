import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';

/**
 * A Phone Card QR that has run out its five minutes. Friendly and actionable, unlike
 * the generic not-found page: the prospect did nothing wrong and the fix is one ask.
 */
export function CodeExpired({ first }: { first: string }) {
  return (
    <div className={`${styles.surface} ${styles.publicPage}`}>
      <main className="flex-1 pt-16">
        <h1 className={`${styles.headline} ${styles.still}`}>This code has expired</h1>
        <p className={styles.companyLine}>Ask {first} to show a new one.</p>
      </main>
      <footer className={styles.footer}>
        <Link href="/privacy" className="underline underline-offset-2">
          Privacy
        </Link>
        <a href="/privacy#remove-details" className="underline underline-offset-2">
          Remove my details
        </a>
      </footer>
    </div>
  );
}
