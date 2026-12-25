'use client';

import { ChevronRight, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiSend } from '@/lib/http/client';
import type { BatchItem } from '@/lib/autopilot/batch';
import signal from '../signal.module.css';

const revision = ({ sessionId, version, key }: BatchItem) => `${sessionId}:${version}:${key}`;

export function BatchReview({ items }: { items: BatchItem[] }) {
  const router = useRouter();
  // Refresh may supply new recipients and new drafts during review. Neither is approved implicitly.
  const [reviewed, setReviewed] = useState(items.map(revision));
  const [excluded, setExcluded] = useState<string[]>([]);
  const [finished, setFinished] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const shown = items.filter((item) => !finished.includes(revision(item)));
  const pending = (item: BatchItem) => !reviewed.includes(revision(item));
  const rows = shown.filter((item) => !pending(item) || excluded.includes(item.sessionId));
  const count = rows.filter(({ sessionId }) => !excluded.includes(sessionId)).length;
  if (!shown.length && !status) return null;
  return (
    <section className={signal.workCard} aria-label="Ready to send">
      {shown.length > 0 && (
        <>
          <h2 className={`${signal.label} px-3.5 pt-3`}>Ready to send</h2>
          <ul>
            {shown.map((item) => {
              const { sessionId, name, email, headline, subject, text } = item;
              const skipped = excluded.includes(sessionId) || pending(item);
              return (
                <li
                  key={revision(item)}
                  className="border-line grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1 border-b px-3.5 py-1"
                >
                  <details className="min-w-0">
                    <summary className="grid min-h-11 cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)] items-start gap-1 py-2 [&::-webkit-details-marker]:hidden">
                      <ChevronRight
                        size={16}
                        aria-hidden="true"
                        className="mt-0.5 [[open]>summary>&]:rotate-90"
                      />
                      <span className="min-w-0">
                        <bdi className="font-semibold">{name}</bdi>
                        {pending(item) && (
                          <small className="block">New or changed. Review before including.</small>
                        )}
                        <small className="text-ink-3 block break-all">
                          <bdi>{email}</bdi>
                        </small>
                        <small className="text-ink-2 block truncate">{headline || subject}</small>
                      </span>
                    </summary>
                    <p className="my-2 text-sm font-semibold break-words">{subject}</p>
                    <p className="pb-3 text-sm break-words whitespace-pre-wrap">{text}</p>
                  </details>
                  <button
                    type="button"
                    disabled={busy}
                    className="grid min-h-11 min-w-11 place-items-center text-sm"
                    aria-label={skipped ? `Include ${name}` : `Leave ${name} out`}
                    onClick={() => {
                      if (pending(item)) setReviewed([...reviewed, revision(item)]);
                      setExcluded(
                        skipped
                          ? excluded.filter((id) => id !== sessionId)
                          : [...excluded, sessionId],
                      );
                    }}
                  >
                    {pending(item) ? (
                      'Include'
                    ) : skipped ? (
                      'Undo'
                    ) : (
                      <X size={18} aria-hidden="true" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="p-3.5">
            <button
              type="button"
              className={`${signal.primary} w-full`}
              disabled={busy || !count}
              onClick={async () => {
                setBusy(true);
                setStatus('');
                try {
                  const result = await apiSend<{ approved: number; skipped: string[] }>(
                    '/api/autopilot/sends/batch',
                    'POST',
                    {
                      rows: rows.map(({ sessionId, version, key }) => ({
                        sessionId,
                        version,
                        key,
                        exclude: excluded.includes(sessionId),
                      })),
                    },
                  );
                  setFinished([
                    ...finished,
                    ...rows
                      .filter(({ sessionId }) => !result.skipped.includes(sessionId))
                      .map(revision),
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
