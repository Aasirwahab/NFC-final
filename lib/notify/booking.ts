import { tabHref } from '@/lib/domain/lead-tabs';
import { escapeHtml } from '@/lib/email/tap-alert';
import type { Mailer } from '@/lib/email/mailer';
import type { Job, JobHandler } from '@/lib/jobs/types';
import { boardDateContext } from '@/lib/rep/board';

type BookingAlertData = {
  to: string | null;
  name: string | null;
  topics: string[];
  timezone: string;
};

export type NotifyBookingDeps = {
  load(job: Job): Promise<BookingAlertData | null>;
  claim(job: Job): Promise<boolean>;
  send: Mailer;
  appUrl: string;
};

export function createNotifyBookingHandler(deps: NotifyBookingDeps): JobHandler {
  return async (context) => {
    const { job } = context;
    const payload = job.payload;
    if (!job.session_id || !payload || typeof payload !== 'object' || Array.isArray(payload))
      return;
    const opened = typeof payload.opened_at === 'string' ? new Date(payload.opened_at) : null;
    if (!opened || !Number.isFinite(opened.getTime())) return;
    const sessionId = job.session_id;

    await context.step('send', 15_000, async () => {
      const lead = await deps.load(job);
      if (!lead?.to) return 'skipped';

      const { timezone } = boardDateContext(opened, lead.timezone);
      const time = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(opened);
      const name = lead.name?.trim();
      const first = name?.split(/\s+/)[0];
      const subject = `${name?.replace(/[\r\n]+/g, ' ') || 'Your lead'}: booking opened, not finished`;
      const firstLine = `${first ? first + "'s" : 'Your lead’s'} booking page was opened at ${time}. We have not seen a booking yet.`;
      const topics = lead.topics.map((topic) => topic.trim()).filter(Boolean);
      const calendar = 'Check your calendar first.';
      const about = topics.length ? `You talked about: ${topics.join(', ')}.` : '';
      const action = `Message ${first ?? 'them'}`;
      const href = new URL(tabHref(sessionId, 'follow'), deps.appUrl).toString();
      const footer = 'Someone else may have opened the link. Turn these off in Settings.';
      const text = [firstLine, calendar, about, `${action}: ${href}`, footer]
        .filter(Boolean)
        .join('\n\n');
      const html = [
        ...[firstLine, calendar, about].filter(Boolean).map((line) => `<p>${escapeHtml(line)}</p>`),
        `<p><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 18px;background:#171717;color:#fff;border-radius:8px">${escapeHtml(action)}</a></p>`,
        `<p>${escapeHtml(footer)}</p>`,
      ].join('\n');

      // There is no verified per-calendar webhook coverage in the rep profile.
      // The database rechecks booking, outreach and erasure immediately before dispatch.
      if (!(await deps.claim(job))) return 'skipped';
      return deps.send({
        to: lead.to,
        subject,
        text,
        html,
        idempotencyKey: `notify_booking:${sessionId}`,
      });
    });
  };
}
