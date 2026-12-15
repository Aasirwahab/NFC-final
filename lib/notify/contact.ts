import { contactAlertEmail, type ContactAlertInput } from '@/lib/email/contact-alert';
import type { Mailer } from '@/lib/email/mailer';
import { PermanentJobError, type JobHandler } from '@/lib/jobs/types';

export type ContactAlertData = Omit<ContactAlertInput, 'sessionUrl'> & {
  status: string;
  to: string | null;
  consentAt: string | null;
  /** The request being alerted (request alerts only): the dedupe key. */
  requestId?: string;
};

/** Contact-form alerts and explicit-request alerts each have their own cooldown. */
export type AlertKind = 'contact' | 'request';

export type NotifyContactDeps = {
  /**
   * The alert for one kind: the contact form's latest submission, or the latest OPEN
   * request whose alert has not gone out (alert_sent_at is null). Null when there is
   * nothing to alert about for that kind.
   */
  load(sessionId: string, kind: AlertKind): Promise<ContactAlertData | null>;
  send: Mailer;
  appUrl: string;
  /** When this session's last contact alert was sent, or null if none was. */
  lastAlertAt(sessionId: string, kind: AlertKind): Promise<string | null>;
  /** True when an alert was already recorded for exactly this submission (consent time). */
  alreadyAlerted(sessionId: string, kind: AlertKind, consentAt: string): Promise<boolean>;
  recordAlert(
    sessionId: string,
    kind: AlertKind,
    consentAt: string,
    requestId?: string,
  ): Promise<void>;
  now?: () => number;
  log(event: string, details: Record<string, unknown>): void;
};

/** Contact-form saves share a cooldown: repeated saves must not spam the rep. */
export const CONTACT_ALERT_WINDOW_MS = 10 * 60_000;

const KINDS: AlertKind[] = ['request', 'contact'];
const MAX_PASSES = 4;

export function createNotifyContactHandler(deps: NotifyContactDeps): JobHandler {
  return async (context) => {
    const sessionId = context.job.session_id;
    if (!sessionId) throw new PermanentJobError('notify_contact job has no session');

    // Saves may land while this job runs (the queue holds one live job per session, so
    // their enqueue is a no-op). After sending, look again until nothing new is open.
    // A request still unread when the passes run out (or that lands after the last read)
    // keeps alert_sent_at null, and the minute cron re-queues it: nothing is lost.
    const handled = new Set<string>();
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      let sentAny = false;
      for (const kind of KINDS) {
        const data = await deps.load(sessionId, kind);
        if (!data) {
          if (kind === 'contact')
            deps.log('contact_alert_skipped', { sessionId, reason: 'missing' });
          continue;
        }
        if ((data.request ? 'request' : 'contact') !== kind) continue;
        if (data.status !== 'active') {
          deps.log('contact_alert_skipped', { sessionId, reason: data.status, kind });
          continue;
        }
        if (!data.to || !data.consentAt || (!data.email && !data.phone && !data.linkedin)) {
          deps.log('contact_alert_skipped', {
            sessionId,
            reason: !data.to ? 'no_rep_email' : 'no_contact',
            kind,
          });
          continue;
        }

        const key = `${kind}:${data.requestId ?? data.consentAt}`;
        if (handled.has(key)) continue;
        handled.add(key);

        // A request is alerted once per request (its consent time), however soon after
        // another; a contact-form save only if the last form alert is over 10 minutes old.
        if (kind === 'request') {
          if (await deps.alreadyAlerted(sessionId, kind, data.consentAt)) continue;
        } else {
          const lastAlert = await deps.lastAlertAt(sessionId, kind);
          const now = (deps.now ?? Date.now)();
          if (lastAlert && now - new Date(lastAlert).getTime() < CONTACT_ALERT_WINDOW_MS) {
            deps.log('contact_alert_skipped', { sessionId, reason: 'recent_alert', kind });
            continue;
          }
        }

        const email = contactAlertEmail({
          ...data,
          sessionUrl: new URL(`/sessions/${sessionId}/edit`, deps.appUrl).toString(),
        });
        const consentAt = data.consentAt;
        const requestId = data.requestId;
        const result = await context.step(`send:${key}`, 15_000, () =>
          deps.send({
            to: data.to!,
            ...email,
            idempotencyKey: `notify_contact:${sessionId}:${kind}:${requestId ?? consentAt}`,
          }),
        );
        if (result === 'skipped') continue;
        await context.step(`record:${key}`, 5_000, async () => {
          await deps.recordAlert(sessionId, kind, consentAt, requestId);
          return null;
        });
        deps.log('contact_alert', { sessionId, result, kind });
        sentAny = true;
      }
      if (!sentAny) return;
    }
  };
}
