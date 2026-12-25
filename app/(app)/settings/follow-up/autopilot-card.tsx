'use client';

import { CopyButton } from '@/components/copy-button';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, buttonStyles } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { clock, minuteOf } from '@/lib/autopilot/copy';
import { apiSend } from '@/lib/http/client';
import { mailboxNames, type MailboxProviderId } from '@/lib/mailbox/types';
import signal from '../../signal.module.css';

const RESULT: Record<string, string> = {
  connected: 'Mailbox connected.',
  cancelled: 'Nothing was connected.',
  expired: 'That took too long. Connect again.',
  no_send_permission: 'Leave "send email" ticked, then connect again.',
  no_address: "We couldn't read the address. Connect again.",
  failed: "Couldn't connect. Try again.",
};

export function AutopilotCard({
  providers,
  connection,
  enabled,
  sendMinute,
  result,
}: {
  providers: MailboxProviderId[];
  connection: {
    provider: MailboxProviderId;
    address: string;
    status: string;
    senderWarning?: string | null;
  } | null;
  enabled: boolean;
  sendMinute: number;
  result?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const connected = connection?.status === 'connected';

  async function change(path: string, method: 'POST' | 'DELETE', body?: unknown) {
    setBusy(true);
    setError(false);
    try {
      await apiSend(path, method, body);
      router.refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const save = (body: object) => change('/api/autopilot/settings', 'POST', body);

  return (
    <section className={signal.settingsFormCard} aria-labelledby="autopilot-title">
      <h2 id="autopilot-title" className="font-display text-ink font-semibold tracking-tight">
        Autopilot
      </h2>
      <div className={signal.settingsFormFields}>
        {result && RESULT[result] ? (
          <p role="status" className="text-ink-2 text-[14px]">
            {RESULT[result]}
          </p>
        ) : null}
        {connected || enabled ? (
          <label className={signal.strictRow}>
            <span>
              <span className="text-ink font-medium">Send my follow-ups</span>
              {connected ? (
                <span className="text-ink-3 block break-all">
                  From <bdi>{connection.address}</bdi>
                </span>
              ) : null}
            </span>
            <input
              type="checkbox"
              className="accent-accent size-6 shrink-0"
              checked={enabled}
              disabled={busy}
              onChange={(event) =>
                save(event.target.checked ? { enabled: true, paused: false } : { enabled: false })
              }
            />
          </label>
        ) : null}
        {connected ? (
          <>
            {connection.senderWarning ? (
              <div className={signal.strictRow}>
                <p>{connection.senderWarning}</p>
                <CopyButton text={connection.senderWarning} />
              </div>
            ) : null}
            {enabled ? (
              <div className={signal.strictRow}>
                <label htmlFor="autopilot-time">Send at</label>
                <Input
                  key={sendMinute}
                  id="autopilot-time"
                  type="time"
                  className="w-32"
                  defaultValue={clock(sendMinute)}
                  disabled={busy}
                  onBlur={(event) => {
                    const minute = minuteOf(event.target.value);
                    if (minute !== null && minute !== sendMinute) save({ sendMinute: minute });
                  }}
                />
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p className="text-ink-2 text-[14px]">
              {connection
                ? `${mailboxNames[connection.provider]} is signed out. Nothing goes out until you connect it.`
                : 'Follow-ups go out by themselves, from your own email.'}
            </p>
            {providers.length ? (
              <div className="grid gap-2">
                {providers.map((provider) =>
                  provider === 'fake' ? (
                    <Button
                      key={provider}
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => change('/api/autopilot/mailbox', 'POST', {})}
                    >
                      Connect {mailboxNames[provider]}
                    </Button>
                  ) : (
                    // A plain link: it leaves the app, so it must not be prefetched.
                    <a
                      key={provider}
                      href={`/api/autopilot/mailbox/${provider}/connect`}
                      className={buttonStyles({ variant: 'secondary' })}
                    >
                      Connect {mailboxNames[provider]}
                    </a>
                  ),
                )}
              </div>
            ) : (
              <p className="text-ink-3 text-[14px]">Connecting a mailbox isn&rsquo;t open yet.</p>
            )}
          </>
        )}
        {error ? (
          <p role="alert" className="text-crit text-[14px]">
            Couldn&rsquo;t save. Try again.
          </p>
        ) : null}
      </div>
      <details className={signal.settingsHelp}>
        <summary>How it works</summary>
        <p>
          People you meet from now on get one email at this time, and one reminder after three days.
          You OK the first three. After that you have two hours to stop or change each one. It ends
          when they reply, book or opt out. We can send from your mailbox but not read it, so we ask
          you about replies.
        </p>
        {connection ? (
          <button
            type="button"
            className="min-h-11 underline underline-offset-2"
            disabled={busy}
            onClick={() => change('/api/autopilot/mailbox', 'DELETE')}
          >
            Disconnect mailbox
          </button>
        ) : null}
      </details>
    </section>
  );
}
