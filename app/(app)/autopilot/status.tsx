import { needCopy, stoppedText, whenLabel } from '@/lib/autopilot/copy';
import type { AutopilotSettings, LeadSend } from '@/lib/autopilot/view';
import { emailHref } from '@/lib/landing/contact-links';
import signal from '../signal.module.css';
import { CheckingRefresh, MessageActions, NeedButton, QuietAction } from './send-actions';

export function AutopilotStatus({
  sessionId,
  settings,
  send,
  connected,
  submittedEmail,
  now,
  timezone,
}: {
  sessionId: string;
  settings: AutopilotSettings;
  send: LeadSend;
  connected: boolean;
  submittedEmail?: string | null;
  now: Date;
  timezone: string;
}) {
  const when = (at: number) => whenLabel(at, now.getTime(), timezone);
  const target = { sessionId, kind: send.kind, version: send.version };
  const email =
    send.reason === 'no_email' && emailHref(submittedEmail) ? submittedEmail : send.email;
  const what = send.kind === 'nudge' ? 'Reminder' : 'Email';

  let text: string;
  let action: React.ReactNode = null;
  if (send.reason === 'bounced') {
    const copy = needCopy('bounced', sessionId);
    text = copy.text;
    action = <NeedButton target={target} copy={copy} />;
  } else if (send.reason === 'checking') text = 'Checking';
  else if (settings.paused && ['planned', 'held'].includes(send.state))
    text = 'Autopilot is paused';
  else if (send.state === 'planned' && !connected) {
    const copy = needCopy('mailbox', sessionId);
    text = copy.text;
    action = <NeedButton target={target} copy={copy} />;
  } else if (send.state === 'planned') {
    text = send.sendNow
      ? 'Going out now'
      : `${what} goes out ${when(Math.max(send.dueAt!, now.getTime()))}`;
  } else if (send.state === 'sending') text = `${what} is going out now`;
  else if (send.state === 'sent') text = `${what} sent ${when(send.sentAt!)}`;
  else if (send.state === 'stopped')
    text = `No more emails. ${stoppedText[send.reason ?? ''] ?? 'You stopped it'}`;
  else if (send.reason === 'paused') text = 'Autopilot is paused';
  else if (send.reason === 'no_email' && email) text = 'Checking email';
  else {
    const copy = needCopy(send.reason ?? '', sessionId, send.email);
    text = copy.text;
    // On the lead itself, a link back to the lead helps nobody.
    if ('action' in copy || ['mailbox', 'check_email'].includes(send.reason ?? ''))
      action = <NeedButton target={target} copy={copy} />;
  }
  return (
    <div className="grid gap-2 text-sm" aria-label="Autopilot">
      {send.reason === 'checking' && <CheckingRefresh />}
      <div className={signal.workRow}>
        <span>
          <strong>{text}</strong>
          {email && ['planned', 'held'].includes(send.state) && (
            <small className="break-all">
              <bdi>{email}</bdi>
            </small>
          )}
        </span>
        {action}
      </div>
      {send.bounceTarget && send.reason !== 'bounced' && (
        <details className={signal.settingsHelp}>
          <summary>More</summary>
          <QuietAction
            target={{ sessionId, ...send.bounceTarget }}
            action="bounced"
            label="It bounced"
          />
        </details>
      )}
      {send.state === 'planned' && send.body && (
        <MessageActions
          target={target}
          subject={send.subject}
          body={send.body}
          sendNow={settings.enabled && !settings.paused && connected && !send.sendNow}
        />
      )}
    </div>
  );
}
