'use client';

import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiSend } from '@/lib/http/client';
import type { BatchItem } from '@/lib/autopilot/batch';
import signal from '../signal.module.css';

export function BatchReview({ items }: { items: BatchItem[] }) {
  const router = useRouter();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [finished, setFinished] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const shown = items.filter(({ key }) => !finished.includes(key));
  const count = shown.filter(({ key }) => !excluded.includes(key)).length;
  if (!shown.length && !status) return null;
  return (
    <section className={signal.workList} aria-label="Ready to send">
      {shown.length > 0 && (
        <>
          <h2 className={signal.label}>Ready to send</h2>
          <ul>
            {shown.map(({ key, name, email, subject, text }) => {
              const skipped = excluded.includes(key);
              return (
                <li
                  key={key}
                  className="border-line grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1 border-b px-3.5 py-1"
                >
                  <details className="min-w-0">
                    <summary className="min-h-11 cursor-pointer py-2">
                      <bdi className="font-semibold">{name}</bdi>
                      <small className="text-ink-3 block break-all">
                        <bdi>{email}</bdi>
                      </small>
                      <small className="text-ink-2 block truncate">{text.split('\n')[0]}</small>
                    </summary>
                    <p className="my-2 text-sm font-semibold break-words">{subject}</p>
                    <p className="pb-3 text-sm break-words whitespace-pre-wrap">{text}</p>
                  </details>
                  <button
                    type="button"
                    disabled={busy}
                    className="grid min-h-11 min-w-11 place-items-center text-sm"
                    aria-label={skipped ? `Include ${name}` : `Leave ${name} out`}
                    onClick={() =>
                      setExcluded(
                        skipped ? excluded.filter((id) => id !== key) : [...excluded, key],
                      )
                    }
                  >
                    {skipped ? 'Undo' : <X size={18} aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="p-3.5">
            <button
              type="button"
              className={signal.primary}
              disabled={busy || !count}
              onClick={async () => {
                setBusy(true);
                setStatus('');
                try {
                  const result = await apiSend<{ approved: number; skipped: string[] }>(
                    '/api/autopilot/sends/batch',
                    'POST',
                    {
                      rows: shown.map(({ sessionId, version, key }) => ({
                        sessionId,
                        version,
                        key,
                        exclude: excluded.includes(key),
                      })),
                    },
                  );
                  setFinished([
                    ...finished,
                    ...shown
                      .filter(({ sessionId }) => !result.skipped.includes(sessionId))
                      .map(({ key }) => key),
                  ]);
                  setStatus(
                    result.skipped.length
                      ? `${result.approved} queued · ${result.skipped.length} to review again`
                      : `${result.approved} queued`,
                  );
                  router.refresh();
                } catch {
                  setStatus('Couldn’t confirm. Refresh and try again.');
                  router.refresh();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy
                ? 'Queuing…'
                : count === 1
                  ? 'Send 1'
                  : count
                    ? `Send all ${count}`
                    : 'Send all'}
            </button>
          </div>
        </>
      )}
      {status && (
        <p className="px-3.5 pb-2 text-sm" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
