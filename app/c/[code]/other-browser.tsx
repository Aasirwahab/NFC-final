import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';

/**
 * A Phone Card page opened in a browser that is not the one that scanned it (for
 * example an in-app scanner, then Safari). Generic on purpose: the visitor has not
 * proven they are the prospect, so the rep's name must not appear.
 */
export function OtherBrowser() {
  return (
    <div className={`${styles.surface} ${styles.publicPage}`}>
      <main className="flex-1 pt-16">
        <h1 className={`${styles.headline} ${styles.still}`}>
          This page opened on another browser
        </h1>
        <p className={styles.companyLine}>Ask the person who shared it to share it again.</p>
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
