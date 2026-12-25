import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';

export function RemovedCard({ note, headingId }: { note?: string; headingId?: string }) {
  return (
    <div className={`${styles.surface} ${styles.publicPage}`}>
      <main className="flex-1 pt-16">
        <h1
          id={headingId}
          tabIndex={headingId ? -1 : undefined}
          className={`${styles.headline} ${styles.still}`}
        >
          These details have been removed
        </h1>
        <p className={styles.companyLine}>
          {note ?? 'This card no longer shows the prospect page.'}
        </p>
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
