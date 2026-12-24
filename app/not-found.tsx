import { TrustShell, trustViewport } from './trust-shell';
import { TrustCard } from './trust-card';
import styles from './trust.module.css';

export const metadata = { title: 'Page not found' };
export const viewport = trustViewport;

export default function NotFound() {
  return (
    <TrustShell>
      <TrustCard title="Page not found" description="Check the link or go back home.">
        <a href="/" className={styles.primary}>
          Back to home
        </a>
      </TrustCard>
    </TrustShell>
  );
}
