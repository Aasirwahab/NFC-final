'use client';

import { useActionState } from 'react';
import { checkEventAction, eventLiveAction } from './event-actions';

export function EventControls({ liveUntil }: { liveUntil: string | null }) {
  const [check, runCheck, checking] = useActionState(checkEventAction, {});
  const [live, startLive, starting] = useActionState(eventLiveAction, { message: '' });

  return (
    <section className="border-line bg-surface shadow-card mt-5 rounded-xl border px-4 py-3.5">
      <h2 className="text-ink text-[15px] font-semibold">Event checks</h2>
      <form action={runCheck} className="mt-2">
        <button type="submit" disabled={checking} className="text-ink-2 text-sm underline">
          {checking ? 'Checking…' : 'Check before event'}
        </button>
      </form>
      {check.message ? <p role="status">{check.message}</p> : null}
      {check.results ? (
        <ul className="mt-2 space-y-1 text-[13px]" aria-live="polite">
          {check.results.map(({ label, ok, ms, reason }) => (
            <li key={label}>
              {label}{' '}
              <span className={ok ? 'text-green-700 dark:text-green-400' : 'text-crit'}>
                {ok ? 'Pass' : 'Fail'}
              </span>{' '}
              · {ms} ms · {reason}
            </li>
          ))}
        </ul>
      ) : null}
      <form action={startLive} className="mt-4 flex flex-wrap items-center gap-2 text-[13px]">
        <label htmlFor="event-minutes">Minutes live</label>
        <input
          className="border-line w-20 rounded-md border px-2 py-1"
          id="event-minutes"
          name="minutes"
          type="number"
          min={1}
          max={720}
          defaultValue={120}
          required
        />
        <button type="submit" disabled={starting} className="text-ink-2 underline">
          Event live
        </button>
      </form>
      {liveUntil ? <p className="mt-2 text-[13px]">Live until {liveUntil} UTC</p> : null}
      {live.message ? (
        <p className="mt-2 text-[13px]" role="status">
          {live.message}
        </p>
      ) : null}
    </section>
  );
}
