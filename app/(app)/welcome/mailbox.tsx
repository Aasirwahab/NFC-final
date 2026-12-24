'use client';
import { useState } from 'react';
import { mailboxNames, type MailboxProviderId } from '@/lib/mailbox/types';
import { apiSend } from '@/lib/http/client';
import { practiceStep } from './actions';
import styles from './welcome.module.css';

export function Mailbox({
  providers,
  failed,
}: {
  providers: MailboxProviderId[];
  failed: boolean;
}) {
  const [error, setError] = useState(failed);
  const [busy, setBusy] = useState(false);
  async function fake() {
    setBusy(true);
    try {
      await apiSend('/api/autopilot/mailbox', 'POST', {});
      await practiceStep('practice');
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <div className={styles.screen}>
      <div className={styles.body}>
        <h1>Send follow-ups from your email</h1>
        {providers.map((p, index) =>
          p === 'fake' ? (
            <button
              key={p}
              disabled={busy}
              onClick={fake}
              className={index ? styles.quiet : styles.main}
            >
              Connect Test mailbox
            </button>
          ) : (
            <a
              key={p}
              className={index ? styles.site : styles.main}
              href={'/api/autopilot/mailbox/' + p + '/connect?from=welcome'}
            >
              Connect {mailboxNames[p]}
            </a>
          ),
        )}
        {error && <p role="alert">Couldn’t connect. Try again or do it later.</p>}
        <form action={practiceStep.bind(null, 'practice')}>
          <button className={styles.skip}>Later</button>
        </form>
      </div>
    </div>
  );
}
