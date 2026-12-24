/**
 * The rep's own mailbox, whoever runs it. Autopilot only ever talks to this.
 *
 * `send` must answer honestly, because the answer decides whether a message may ever be tried again:
 *   sent       it left.
 *   not_sent   it certainly did not. `retry` says whether trying the same again could work.
 *   signed_out the mailbox no longer lets us in, so it certainly did not leave.
 *   unsure     no clear answer (a timeout, a broken reply). It is never sent again.
 * A throw counts as `unsure`.
 */
export type MailMessage = {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo: string | null;
  headers: Record<string, string>;
};

export type SendOutcome =
  | { status: 'sent'; providerId?: string | null }
  | { status: 'not_sent'; retry: boolean }
  | { status: 'signed_out' }
  | { status: 'unsure' };

export interface Mailbox {
  address: string;
  capabilities: { seesReplies: boolean };
  /** `idempotencyKey` is the same for every attempt at one message. */
  send(message: MailMessage, idempotencyKey: string): Promise<SendOutcome>;
  /** Only when `seesReplies`: what came back from this person since. */
  outcome?(message: {
    to: string;
    idempotencyKey: string;
  }): Promise<'none' | 'replied' | 'bounced'>;
}

export const MAILBOX_PROVIDERS = ['google', 'microsoft', 'fake'] as const;
export type MailboxProviderId = (typeof MAILBOX_PROVIDERS)[number];
export const mailboxNames: Record<MailboxProviderId, string> = {
  google: 'Gmail',
  microsoft: 'Outlook',
  fake: 'Test mailbox',
};
