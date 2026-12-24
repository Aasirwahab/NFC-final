import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import type { AutopilotView } from '@/lib/autopilot/view';
import signal from '../signal.module.css';
import { foldMailbox, goingOut, resultLine } from './lists';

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
      <Link href="/autopilot" className={`${signal.settingsRow} ${signal.workCard} px-3.5`}>
        <span>
          Autopilot<small>Couldn&rsquo;t load. Open to try again.</small>
        </span>
      </Link>
    );
  }
  const view = read.value;
  if (!view?.settings.enabled) return null;
  const { items, mailbox } = foldMailbox(view.needs);
  const needs = items.length + (mailbox ? 1 : 0);
  const line = view.settings.paused
    ? 'Autopilot is paused'
    : goingOut(view.upcoming, now.getTime(), timeZone);
  const nextCount = view.upcoming.filter(({ dueAt }) => dueAt === view.upcoming[0]?.dueAt).length;
  const small = [
    view.upcoming.length > nextCount ? `${view.upcoming.length} planned` : null,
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
