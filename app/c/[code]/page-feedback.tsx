'use client';
import { useEffect, useState } from 'react';
import { apiSend } from '@/lib/http/client';

const answers = [
  ['useful', 'Useful'],
  ['unclear', 'Unclear'],
  ['booking-help', 'Trouble booking'],
] as const;

/** Starts only after opt-in. Discard partial time when sharing stops. */
export function watchVisible(report: (seconds: 30 | 120) => void) {
  let accrued = 0;
  let start: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const milestones = [30, 120] as const;
  let index = 0;
  function update() {
    clearTimeout(timer);
    const now = performance.now();
    if (start !== undefined) accrued += now - start;
    start = undefined;
    if (document.visibilityState !== 'visible') return;
    let next = milestones[index];
    while (next && accrued >= next * 1000) {
      report(next);
      next = milestones[++index];
    }
    if (next) {
      start = now;
      timer = setTimeout(update, Math.ceil(next * 1000 - accrued));
    }
  }
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', update);
  };
}

export function PageFeedback({ code, first }: { code: string; first: string }) {
  const [choice, setChoice] = useState('');
  const [sharing, setSharing] = useState(false);
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const path = '/api/landing/' + encodeURIComponent(code) + '/feedback/';
  useEffect(() => {
    if (!sharing) return;
    return watchVisible((seconds) => {
      void apiSend(path + 'visible-' + seconds, 'POST', {}).catch(() => undefined);
    });
  }, [sharing, path]);
  async function answer(signal: string) {
    if (state === 'sending' || state === 'done') return;
    setChoice(signal);
    setState('sending');
    try {
      await apiSend(path + signal, 'POST', {});
      setState('done');
    } catch {
      setState('error');
    }
  }
  return (
    <details className="my-4 text-sm">
      <summary className="cursor-pointer py-3">
        Was this page useful?{sharing ? ' · Sharing time' : ''}
      </summary>
      <p>{first} can see your answer on this card.</p>

      <div className="my-2 flex flex-wrap gap-2">
        {answers.map(([signal, label]) => (
          <button
            key={signal}
            type="button"
            aria-disabled={state === 'sending' || state === 'done'}
            className="min-h-11 rounded-full border px-3"
            onClick={() => void answer(signal)}
          >
            {state === 'done' && choice === signal ? '✓ ' : ''}
            {label}
          </button>
        ))}
      </div>
      <p role="status">
        {state === 'done'
          ? 'Thanks for your feedback. You chose ' +
            answers.find(([key]) => key === choice)?.[1] +
            '.'
          : state === 'error'
            ? 'Could not send. Please try again.'
            : state === 'sending'
              ? 'Sending…'
              : ''}
      </p>
      <label className="mt-3 flex min-h-11 items-start gap-2">
        <input
          type="checkbox"
          className="mt-1 size-5 shrink-0"
          checked={sharing}
          onChange={(event) => setSharing(event.target.checked)}
        />
        Let {first} know when this page has been visible for 30 seconds and 2 minutes from now.
        Uncheck to stop.
      </label>
    </details>
  );
}
