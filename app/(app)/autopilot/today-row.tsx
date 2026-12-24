import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { loadAutopilot, type AutopilotView } from '@/lib/autopilot/view';
import signal from '../signal.module.css';
import { foldMailbox, goingOut, resultLine } from './lists';

/** Autopilot's one row on Today. Nothing for a rep who has not switched it on. */
export async function AutopilotToday({
  userId,
  timeZone,
  now,
}: {
  userId: string;
  timeZone: string;
  now: Date;
}) {
  let view: AutopilotView | null;
  try {
    view = await loadAutopilot(userId, now.getTime());
  } catch (error) {
    // Today must open whatever happens here, but never as if nothing were waiting.
    console.error(
      JSON.stringify({
        event: 'autopilot_today_failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return (
      <Link href="/autopilot" className={`${signal.settingsRow} ${signal.workCard} px-3.5`}>
        <span>
          Autopilot<small>Couldn&rsquo;t load. Open to try again.</small>
        </span>
      </Link>
    );
  }
  if (!view?.settings.enabled) return null;
  const { items, mailbox } = foldMailbox(view.needs);
  const needs = items.length + (mailbox ? 1 : 0);
  const line = view.settings.paused
    ? 'Autopilot is paused'
    : goingOut(view.upcoming, now.getTime(), timeZone);
  const small = [
    needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : null,
    view.results ? resultLine(view.results) : null,
  ].filter(Boolean);
  return (
    <Link
      href="/autopilot"
      className={`${signal.settingsRow} ${signal.workCard} px-3.5`}
      transitionTypes={['nav-forward']}
    >
      <span>
        {line}
        {small.length ? <small>{small.join(' · ')}</small> : null}
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </Link>
  );
}
