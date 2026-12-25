'use client';
import { useState } from 'react';
import { mailboxNames, type MailboxProviderId } from '@/lib/mailbox/types';
import { apiSend } from '@/lib/http/client';
import { practiceStep } from './actions';
import { Mail } from 'lucide-react';
import { ProgressBar } from './elements';
import styles from './welcome.module.css';

export function Mailbox({
  providers,
  failed,
  children,
}: {
  providers: MailboxProviderId[];
  failed: boolean;
  children: React.ReactNode;
}) {
  const [error, setError] = useState(failed);
  const [busy, setBusy] = useState(false);
  async function fake() {
    setBusy(true);
    try {
      await apiSend('/api/autopilot/mailbox', 'POST', { welcome: true });
      await practiceStep('practice');
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <div className={styles.screen}>
      <ProgressBar step={3}>
        <form action={practiceStep.bind(null, 'practice')}>
          <button className={styles.link}>Skip</button>
        </form>
      </ProgressBar>
      <div className={styles.body}>
        <h1>Follow-ups that send themselves</h1>
        <p>From your own email. You see each one first.</p>
        {children}
        <p className={styles.role}>
          You OK the first three. Then you have at least two hours to change or stop each one.
        </p>
      </div>
      <footer className={styles.foot}>
        {providers.map((p) =>
          p === 'fake' ? (
            <button
              key={p}
              disabled={busy}
              onClick={fake}
              className={styles.quiet + ' ' + styles.prov}
            >
              <Mail aria-hidden />
              Connect Test mailbox
            </button>
          ) : (
            <a
              key={p}
              className={styles.quiet + ' ' + styles.prov}
              href={'/api/autopilot/mailbox/' + p + '/connect?from=welcome'}
            >
              <Mail aria-hidden />
              Connect {mailboxNames[p]}
            </a>
          ),
        )}
        {error && <p role="alert">Couldn’t connect. Try again or do it later.</p>}
        <form action={practiceStep.bind(null, 'practice')}>
          <button className={styles.link}>Later</button>
        </form>
      </footer>
    </div>
  );
}
