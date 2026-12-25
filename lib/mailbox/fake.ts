import type { Mailbox, MailMessage, SendOutcome } from './types';

/**
 * A mailbox that sends nothing. For tests and local work only: opening it on a production build or
 * deployment throws, so a real rep can never be told a message went when it did not.
 */
export type FakeOutbox = {
  /** What "left", by idempotency key. */
  sent: Map<string, MailMessage>;
  /** Every call, so a test can see a second one. */
  calls: string[];
  next: (SendOutcome | Error)[];
  replies: Map<string, 'replied' | 'bounced'>;
};
export const newOutbox = (): FakeOutbox => ({
  sent: new Map(),
  calls: [],
  next: [],
  replies: new Map(),
});

export const fakeMailboxAllowed = (vars: {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  AUTOPILOT_FAKE_MAILBOX?: boolean;
}) =>
  vars.AUTOPILOT_FAKE_MAILBOX === true &&
  vars.NODE_ENV !== 'production' &&
  vars.VERCEL_ENV === undefined;

const shared = newOutbox();

export function openFakeMailbox(
  address: string,
  vars: Parameters<typeof fakeMailboxAllowed>[0],
  outbox: FakeOutbox = shared,
  seesReplies = false,
): Mailbox {
  if (!fakeMailboxAllowed(vars))
    throw new Error('the fake mailbox is for tests and local work only');
  return {
    address,
    capabilities: { seesReplies },
    async send(message, idempotencyKey) {
      outbox.calls.push(idempotencyKey);
      const scripted = outbox.next.shift();
      if (scripted instanceof Error) throw scripted;
      if (scripted && scripted.status !== 'sent') return scripted;
      outbox.sent.set(idempotencyKey, message);
      return { status: 'sent', providerId: `fake-${idempotencyKey}` };
    },
    async outcome({ to }) {
      return outbox.replies.get(to.toLowerCase()) ?? 'none';
    },
  };
}
