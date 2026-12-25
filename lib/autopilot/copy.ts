import { suggestedDomain } from './address';
import { tabHref } from '@/lib/domain/lead-tabs';

/** What the rep reads and the one thing to tap, for each reason a message waits. PURE. */

export type RepAction =
  | 'approve'
  | 'bounced'
  | 'correct_email'
  | 'clear'
  | 'edit'
  | 'hold'
  | 'mark_sent'
  | 'no_reply'
  | 'release'
  | 'retry'
  | 'send_now'
  | 'stop';

export type NeedCopy = { text: string } & (
  { button: string; action: RepAction } | { button: string; href: string }
);

export type ManualChannel = 'linkedin' | 'whatsapp' | 'text';

export const manualFollowupLabel: Record<ManualChannel, string> = {
  linkedin: 'Send on LinkedIn',
  whatsapp: 'Send on WhatsApp',
  text: 'Send a text',
};

export function needCopy(
  reason: string,
  sessionId: string,
  email: string | null = null,
  manualChannel?: ManualChannel,
): NeedCopy {
  const details = tabHref(sessionId, 'details');
  switch (reason) {
    case 'no_topic':
      return { text: 'No topic yet', button: 'Add topic', href: details };
    case 'no_email':
      return manualChannel
        ? {
            text: manualChannel === 'linkedin' ? 'LinkedIn only' : 'Phone only',
            button: 'Open',
            href: tabHref(sessionId, 'follow'),
          }
        : { text: 'No email', button: 'Add email', href: details };
    case 'check_email': {
      const domain = suggestedDomain(email);
      return domain
        ? { text: 'Check this email', button: `Use ${domain}?`, action: 'correct_email' }
        : { text: 'Check this email', button: 'Edit email', href: details };
    }
    case 'bounced':
      return { text: 'Email bounced. Add a new address.', button: 'Edit email', href: details };
    case 'doubtful_name':
      return { text: 'Is the name right?', button: "It's right", action: 'clear' };
    case 'personal_address':
      return {
        text: 'Personal email, not given by them',
        button: 'Write',
        href: tabHref(sessionId, 'follow'),
      };
    case 'unknown_address':
      return { text: 'Work or personal email?', button: "It's work", action: 'clear' };
    case 'unconfirmed_address':
      return { text: 'Confirm their email', button: 'Confirm', action: 'clear' };
    case 'earlier_contact':
      return { text: 'You may have written before', button: 'Send anyway', action: 'clear' };
    case 'page_unavailable':
      return { text: 'Their page isn’t ready', button: 'Try again', action: 'retry' };
    case 'page_review':
      return {
        text: 'Their page needs your review',
        button: 'Review',
        href: tabHref(sessionId, 'page'),
      };
    case 'mailbox':
      return {
        text: 'Your mailbox is signed out',
        button: 'Reconnect',
        href: '/settings/follow-up',
      };
    case 'reply_unknown':
      return { text: 'Any reply yet?', button: 'No reply yet', action: 'no_reply' };
    case 'needs_approval':
      return { text: 'Ready for your OK', button: 'Approve', action: 'approve' };
    case 'unsure':
      return {
        text: 'May have gone. Check your Sent folder',
        button: 'It went',
        action: 'mark_sent',
      };
    case 'rep_hold':
      return { text: 'On hold', button: 'Let it go', action: 'release' };
    default:
      return { text: "Didn't go out", button: 'Try again', action: 'retry' };
  }
}

export const LIMIT_LINE = 'Daily limit reached. Remaining emails move to the next send day.';
export const BOUNCE_PAUSE_LINE = 'Autopilot paused because too many emails bounced.';

export const stoppedText: Record<string, string> = {
  replied: 'They replied',
  booked: 'They booked',
  opted_out: 'They asked for no more emails',
  bounced: 'Their address bounced',
  callback_answered: 'You answered their request',
  recipient_changed: 'Recipient details changed',
  sent_by_hand: 'You wrote yourself',
  met_in_person: 'Met in person',
  left_team: 'You left the team',
};

/** "9:00", "tomorrow at 9:00", "Thu 14 Jan at 9:00", in the rep's zone. */
export function whenLabel(at: number, now: number, timeZone: string): string {
  const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(ms);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(at)
    .replace(/^0/, '');
  if (day(at) === day(now)) return `at ${time}`;
  if (day(at) === day(now + 86_400_000)) return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(at)
    .replace(',', '');
  return `${date} at ${time}`;
}

export const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export function minuteOf(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
