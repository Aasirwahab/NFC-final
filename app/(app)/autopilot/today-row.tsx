import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { BOUNCE_PAUSE_LINE, LIMIT_LINE } from '@/lib/autopilot/copy';
import type { AutopilotView } from '@/lib/autopilot/view';
import signal from '../signal.module.css';
import { goingOut } from './lists';
import { CheckingRefresh } from './send-actions';

/** Autopilot's one row on Today. Nothing for a rep who has not switched it on. */
export function AutopilotToday({
  read,
  timeZone,
  now,
}: {
  read: { ok: true; value: AutopilotView | null } | { ok: false };
  timeZone: string;
  now: Date;
}) {
  if (!read.ok) {
    return (
      <Link
        href="/autopilot"
        className={`${signal.settingsRow} ${signal.workCard} ${signal.autopilotTodayRow}`}
      >
        <span>
          Autopilot<small>Couldn&rsquo;t load. Open to try again.</small>
        </span>
      </Link>
    );
  }
  const view = read.value;
  if (!view?.settings.enabled) return null;
  const outgoing = view.upcoming.length > 0;
  const sent = view.results?.sent ? `Sent ${view.results.sent}` : null;
  // One problem, said once, however many people it holds up.
  const line = view.settings.paused
    ? view.settings.bouncePaused
      ? BOUNCE_PAUSE_LINE
      : 'Autopilot is paused'
    : view.needs.some(({ reason }) => reason === 'mailbox')
      ? 'Reconnect your email'
      : outgoing
        ? goingOut(view.upcoming, now.getTime(), timeZone)
        : (sent ?? 'Nothing waiting to go');
  return (
    <Link
      href="/autopilot"
      className={`${signal.settingsRow} ${signal.workCard} ${signal.autopilotTodayRow}`}
      transitionTypes={['nav-forward']}
    >
      {view.upcoming.some(({ checking }) => checking) && <CheckingRefresh />}
      <span>
        {line}
        {view.upcoming.some(({ limitDeferred }) => limitDeferred) ? (
          <small>{LIMIT_LINE}</small>
        ) : outgoing && sent ? (
          <small>{sent}</small>
        ) : null}
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}
