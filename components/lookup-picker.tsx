'use client';

import { ExternalLink } from 'lucide-react';
import s from '@/app/(app)/sessions/[id]/edit/session.module.css';
import { useEffect, useRef, useState } from 'react';
import { apiSend, NetworkError } from '@/lib/http/client';
import {
  classifyFailure,
  COMPANY_LOOKUP_TIMEOUT_MS,
  failureText,
  LOOKUP_TIMEOUT_MS,
  lookupMessage,
  profileSearchHint,
  resultsStillWanted,
  shouldSearchOnBlur,
  withTimeout,
  type LookupFailure,
} from '@/lib/lookup/picker-state';
import type { LookupStatus } from '@/lib/search/types';

export type PickerItem = {
  key: string;
  primary: string;
  secondary?: string;
  /** Where the rep can look at this candidate before choosing it (opens in a new tab). */
  checkUrl?: string;
  badge?: string;
  /** Highlights the row: the one we would suggest (the rep still taps). */
  likely?: boolean;
  value: string;
};

export type LookupPickerApi = {
  run: (override?: Record<string, unknown>) => void;
  /** Search only if the question is new since the last search (for leaving a field). */
  runIfChanged: () => void;
};

/**
 * Quiet help for a field: the parent starts the search in the background (a pause in
 * typing, leaving a field, a card scan); candidates show only when found and the rep
 * taps the right one. Suggests only; it never fills anything on its own.
 */
export function LookupPicker({
  busyText,
  foundText,
  disabled,
  path,
  body,
  queryText,
  toItems,
  onPick,
  onReady,
  filled = false,
  timeoutMs = path === '/api/lookup/company' ? COMPANY_LOOKUP_TIMEOUT_MS : LOOKUP_TIMEOUT_MS,
  emptyMessage,
  failureLabel,
  retryInline = true,
}: {
  failureLabel?: string;
  retryInline?: boolean;
  /** Replaces "Nothing found for …" when the search answered with no candidates. */
  emptyMessage?: string;
  /** One muted line while a search runs ("Looking for their LinkedIn…"). */
  busyText: string;
  /** Heading over the candidates ("Is this them?"). */
  foundText: string;
  /** Not enough typed yet to search: nothing is shown. */
  disabled: boolean;
  path: string;
  body: () => Record<string, unknown>;
  /** The request as the rep would say it ("Sarah Lee at Acme"): shown with the results, and what "changed" means. */
  queryText: (body: Record<string, unknown>) => string;
  toItems: (response: never) => PickerItem[];
  onPick: (value: string) => void;
  /** Lets a parent start the lookup itself (after a card scan, or on leaving a field). */
  onReady?: (api: LookupPickerApi) => void;
  /** The field already has a value: the button reads "Search again". */
  filled?: boolean;
  /** How long the rep waits for an answer; the slow LinkedIn search asks for longer. */
  timeoutMs?: number;
}) {
  const [busy, setBusy] = useState(false);
  // The answer, with the question it answers: it stays on screen while a new search runs.
  const [result, setResult] = useState<{
    query: string;
    items: PickerItem[];
    status: LookupStatus;
    /** Was the field already filled when this search began? */
    filledAtStart: boolean;
  } | null>(null);
  const [failure, setFailure] = useState<LookupFailure | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  // What the shown answer (or failure) was asked for. Typing something else makes it stale.
  const [askedFor, setAskedFor] = useState('');

  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const lastQuery = useRef<string | null>(null);
  const runningQuery = useRef<string | null>(null);
  // The newest props, for a handle a parent calls later (a blur, a scan).
  const live = useRef({ body, queryText, disabled, filled, busy });
  useEffect(() => {
    live.current = { body, queryText, disabled, filled, busy };
  });

  // A screen the rep has left cancels its search.
  useEffect(
    () => () => {
      latest.current++;
      inFlight.current?.abort();
      // A suspended capture may come back. Don't leave an aborted search spinning.
      runningQuery.current = null;
      setBusy(false);
    },
    [],
  );

  const current = body();
  const currentQuery = queryText(current);
  const hint =
    path === '/api/lookup/linkedin' && !filled
      ? profileSearchHint(current.name, current.company)
      : undefined;
  const fresh = askedFor === currentQuery;

  async function run(override?: Record<string, unknown>) {
    const sent = override ?? live.current.body();
    if (path === '/api/lookup/linkedin' && profileSearchHint(sent.name, sent.company)) return;
    const query = live.current.queryText(sent);
    // A double tap must not pay for the same search twice (a scan's override carries new facts).
    if (runningQuery.current === query || (override && lastQuery.current === query)) return;
    runningQuery.current = query;
    lastQuery.current = query;
    // A slow answer to an older request must never replace a newer one.
    const mine = ++latest.current;
    // ...and its request is cancelled, so a slow older search does not keep a connection busy.
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const filledAtStart = live.current.filled;
    setBusy(true);
    setFailure(null);
    setAskedFor(query);
    try {
      if (navigator.onLine === false) throw new NetworkError(false);
      const response = await withTimeout(
        apiSend<{ status?: LookupStatus }>(path, 'POST', sent, {
          signal: controller.signal,
          timeoutMs,
        }),
        timeoutMs,
      );
      if (mine !== latest.current) return;
      setShowOthers(false);
      // The rep filled the field while this ran: their answer stands, so no candidates.
      setResult(
        resultsStillWanted(filledAtStart, live.current.filled)
          ? {
              query,
              items: toItems(response as never),
              filledAtStart,
              status: response.status ?? 'complete',
            }
          : null,
      );
    } catch (caught) {
      controller.abort();
      if (mine !== latest.current) return;
      setResult(null);
      lastQuery.current = null;
      setFailure(classifyFailure(caught, navigator.onLine));
    } finally {
      if (mine === latest.current) {
        runningQuery.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    onReady?.({
      run: (override) => void run(override),
      // Leaving a field: search once, only for a new, usable, unfilled question.
      runIfChanged: () => {
        const l = live.current;
        const query = l.queryText(l.body());
        if (
          shouldSearchOnBlur({
            enabled: !l.disabled,
            filled: l.filled,
            query,
            lastQuery: lastQuery.current,
          })
        ) {
          void run();
        }
      },
    });
    // `run` reads the newest props from `live`; the handle stays valid for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onReady]);

  // Suggestions from a search that began on an empty field go away once the rep types in it.
  const shownItems =
    result && result.query === currentQuery && resultsStillWanted(result.filledAtStart, filled)
      ? result.items
      : null;
  const clearResult = () => setResult(null);

  return (
    <div className="mt-1.5 text-[13px] empty:hidden">
      {busy ? (
        <p className="text-ink-3" role="status">
          {busyText}
        </p>
      ) : null}

      {hint && !busy ? (
        <p className="text-ink-3" role="status">
          {hint}
        </p>
      ) : null}

      {/* A background search that found nothing or failed stays quiet: one muted line. */}
      {!hint && fresh && !busy && (failure || (shownItems !== null && shownItems.length === 0)) ? (
        <p className="text-ink-3" role="status">
          {path === '/api/lookup/linkedin' &&
          (failure === 'unavailable' || result?.status === 'down')
            ? 'Search is down. Scan their QR or paste their link.'
            : failure
              ? `${failureLabel && failure !== 'unavailable' && failure !== 'offline' ? `${failureLabel}: ` : ''}${failureText(failure)}`
              : lookupMessage(
                  result?.status ?? 'complete',
                  askedFor,
                  emptyMessage,
                  path === '/api/lookup/company',
                )}
          {retryInline ? (
            <>
              {' '}
              <button
                type="button"
                onClick={() => void run()}
                className="text-ink-2 underline underline-offset-2"
              >
                Search again
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      {shownItems && shownItems.length > 0 ? (
        <p className="text-ink-2 font-medium">{foundText}</p>
      ) : null}

      {shownItems && shownItems.length > 0 ? (
        path === '/api/lookup/linkedin' ? (
          <ul className={s.matches} aria-live="polite">
            {shownItems.slice(0, 3).map((item) => {
              const [name, ...info] = item.primary.split(/\s+[-–—|]\s+/);
              const description = info.join(', ') || item.secondary;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => {
                      if (resultsStillWanted(result?.filledAtStart ?? false, live.current.filled))
                        onPick(item.value);
                      clearResult();
                    }}
                  >
                    <span>
                      <strong dir="auto">{name}</strong>
                      <span dir="auto">{description}</span>
                    </span>
                    <small title={item.badge}>
                      {item.likely
                        ? 'Best match'
                        : item.badge?.startsWith('Same name')
                          ? 'Same name'
                          : 'Maybe'}
                    </small>
                  </button>
                  {item.checkUrl && (
                    <a
                      aria-label={[
                        'Check LinkedIn profile for ' + name,
                        description,
                        'opens in a new tab',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                      href={item.checkUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink size={16} />
                    </a>
                  )}
                </li>
              );
            })}
            <li>
              <button type="button" onClick={clearResult}>
                None of these
              </button>
            </li>
          </ul>
        ) : (
          <ul className="mt-2 flex flex-col gap-2" aria-live="polite">
            {(showOthers || !shownItems.some((i) => i.likely)
              ? shownItems
              : shownItems.filter((i) => i.likely)
            ).map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  onClick={() => {
                    // The rep may have typed since the list appeared: never overwrite that.
                    if (resultsStillWanted(result?.filledAtStart ?? false, live.current.filled)) {
                      onPick(item.value);
                    }
                    clearResult();
                  }}
                  className={`w-full rounded-xl border px-3.5 py-3 text-left ${
                    item.likely
                      ? 'border-accent bg-accent-soft'
                      : 'border-line bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:border-ink-3'
                  }`}
                >
                  <span className="flex flex-wrap items-center justify-between gap-x-2">
                    <span className="text-ink min-w-0 text-[15px] font-medium wrap-anywhere">
                      {item.primary}
                    </span>
                    {item.badge ? (
                      <span className="text-ink-3 shrink-0 font-mono text-[10px] tracking-[0.08em] uppercase">
                        {item.badge}
                      </span>
                    ) : null}
                  </span>
                  {item.secondary ? (
                    <span className="text-ink-3 mt-0.5 block text-[13px] leading-snug">
                      {item.secondary}
                    </span>
                  ) : null}
                </button>
                {item.checkUrl ? (
                  <a
                    href={item.checkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 mt-1 ml-1 inline-block text-[12px] underline underline-offset-2"
                  >
                    Open to check
                  </a>
                ) : null}
              </li>
            ))}
            {!showOthers && shownItems.some((i) => i.likely) && shownItems.length > 1 ? (
              <li>
                <button
                  type="button"
                  onClick={() => setShowOthers(true)}
                  className="text-ink-2 text-[13px] font-medium underline underline-offset-2"
                >
                  Other ({shownItems.length - 1})
                </button>
              </li>
            ) : null}
            <li>
              <button
                type="button"
                onClick={clearResult}
                className="text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 text-[13px] underline underline-offset-2"
              >
                None of these? Enter it manually.
              </button>
            </li>
          </ul>
        )
      ) : null}
    </div>
  );
}
