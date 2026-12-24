import { needCopy, stoppedText, whenLabel } from '@/lib/autopilot/copy';
import { getAutopilotSettings, leadSend } from '@/lib/autopilot/view';
import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { getConnection } from '@/lib/mailbox';
import { boardDateContext } from '@/lib/rep/board';
import signal from '../signal.module.css';
import { NeedButton, QuietAction } from './send-actions';

/**
 * Autopilot on one lead's page: what happens next, and one button. Mount it anywhere in the rep
 * app: it finds the signed-in rep itself, and shows nothing while the feature is off, the rep has
 * not switched it on, or the lead is not theirs.
 */
export async function AutopilotStatus({ sessionId }: { sessionId: string }) {
  if (!env.AUTOPILOT_ENABLED) return null;
  const { userId } = await requireRep();
  const [settings, send, profile, connection] = await Promise.all([
    getAutopilotSettings(userId),
    leadSend(userId, sessionId),
    getProfile(userId),
    getConnection(userId),
  ]);
  if (!settings?.enabled || !send) return null;
  const now = new Date();
  const { timezone } = boardDateContext(now, profile?.timezone ?? 'UTC');
  const when = (at: number) => whenLabel(at, now.getTime(), timezone);
  const target = { sessionId, kind: send.kind, version: send.version };
  const what = send.kind === 'nudge' ? 'Reminder' : 'Email';

  let text: string;
  let action: React.ReactNode = null;
  if (settings.paused && ['planned', 'held'].includes(send.state)) text = 'Autopilot is paused';
  else if (send.state === 'planned' && connection?.status !== 'connected') {
    const copy = needCopy('mailbox', sessionId);
    text = copy.text;
    action = <NeedButton target={target} copy={copy} />;
  } else if (send.state === 'planned') {
    text = `${what} goes out ${when(Math.max(send.dueAt!, now.getTime()))}`;
    action = <QuietAction target={target} action="hold" label="Hold" />;
  } else if (send.state === 'sending') text = `${what} is going out now`;
  else if (send.state === 'sent') text = `${what} sent ${when(send.sentAt!)}`;
  else if (send.state === 'stopped')
    text = `No more emails. ${stoppedText[send.reason ?? ''] ?? 'You stopped it'}`;
  else if (send.reason === 'paused') text = 'Autopilot is paused';
  else if (send.reason === 'checking') text = 'Checking';
  else {
    const copy = needCopy(send.reason ?? '', sessionId);
    text = copy.text;
    // On the lead itself, a link back to the lead helps nobody.
    if ('action' in copy || send.reason === 'mailbox')
      action = <NeedButton target={target} copy={copy} />;
  }
  return (
    <section className={`${signal.workRow} ${signal.workCard} px-3.5`} aria-label="Autopilot">
      <span>
        Autopilot<small>{text}</small>
        {send.reason === 'unconfirmed_address' && send.email ? (
          <small className="break-all">
            <bdi>{send.email}</bdi>
          </small>
        ) : null}
      </span>
      {action}
    </section>
  );
}
