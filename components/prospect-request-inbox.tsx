'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, buttonStyles } from '@/components/ui/button';
import type { RepRequest } from '@/lib/db/requests';
import { channelLabels, bestTimeLabels } from '@/lib/domain/prospect-requests-view';
import { requestReplyLink } from '@/lib/domain/prospect-request-reply';
import { pollRequests } from '@/lib/browser/request-poll';
import { recheckRequest } from '@/lib/browser/request-recheck';
import { apiGet, apiSend } from '@/lib/http/client';

export function ProspectRequestInbox({
  initial,
  sessionId,
  eventId,
  showAbove = 0,
}: {
  initial: RepRequest[];
  sessionId?: string;
  eventId?: string;
  /** The list shows only above this many open requests; polling runs at every count. */
  showAbove?: number;
}) {
  const [requests, setRequests] = useState(initial);
  const [error, setError] = useState('');
  const router = useRouter();
  const lastIds = useRef(initial.map((r) => r.id).join(','));
  const path = sessionId
    ? `/api/requests?contact=${encodeURIComponent(sessionId)}`
    : eventId
      ? `/api/requests?event=${encodeURIComponent(eventId)}`
      : '/api/requests';
  useEffect(
    () =>
      pollRequests<{ requests: RepRequest[] }>(
        path,
        (value) => {
          setRequests(value.requests);
          const ids = value.requests.map((r) => r.id).join(',');
          if (lastIds.current !== ids) {
            lastIds.current = ids;
            router.refresh();
          }
        },
        // The server rendered `initial`: no read on mount, then a slow, backing-off poll.
        { intervalMs: 30_000, immediate: false, backoff: 1.5, maxMs: 120_000 },
      ),
    [path, router],
  );

  async function refresh() {
    try {
      setRequests((await apiGet<{ requests: RepRequest[] }>(path)).requests);
    } catch {
      /* Keep the last confirmed rows while offline. */
    }
  }

  async function done(row: RepRequest) {
    setError('');
    try {
      await apiSend(
        `/api/sessions/${encodeURIComponent(row.sessionId)}/requests/${encodeURIComponent(row.id)}/done`,
        'POST',
      );
      setRequests((rows) => rows.filter((r) => r.id !== row.id));
      router.refresh();
    } catch {
      setError('Could not save. Check whether the request was cancelled.');
      await refresh();
    }
  }
  if (requests.length <= showAbove && !error) return null;
  return (
    <section aria-label="Contact requests" className="mt-4 min-w-0">
      <h2 className="text-ink font-semibold">Contact requests</h2>
      <div aria-live="polite" className="sr-only">
        {requests.length} open contact request{requests.length === 1 ? '' : 's'}
      </div>
      {requests.map((row) => (
        <RequestRow
          key={row.id}
          row={row}
          onDone={() => done(row)}
          onStale={() => void refresh()}
        />
      ))}
      {error ? (
        <p role="alert" className="text-crit mt-2 text-sm">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function RequestRow({
  row,
  onDone,
  onStale,
}: {
  row: RepRequest;
  onDone: () => Promise<void>;
  onStale: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = row.prospectName?.trim() || 'This contact';
  async function open() {
    setBusy(true);
    setError('');
    try {
      // A cached row is not permission: recheck this exact request and channel.
      const fresh = await recheckRequest(row);
      if (!fresh) {
        setOpened(false);
        setError('This request has changed or was cancelled. Refreshing the list.');
        onStale();
        return;
      }
      const link = requestReplyLink({
        channel: fresh.channel,
        contact: fresh.contact,
        prospectName: fresh.prospectName,
        repFullName: fresh.repFullName,
        businessName: fresh.businessName,
        eventName: fresh.eventName,
        pageUrl: new URL(fresh.pagePath, window.location.origin).href,
      });
      if (!link) {
        setError('Could not open this contact. Please check their details.');
        return;
      }
      setOpened(true);
      window.location.href = link.href;
    } catch {
      setError('Could not check this request. Please try again in a moment.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="border-line border-b py-4">
      <p className="text-ink text-base font-semibold wrap-anywhere">
        <Link
          href={`/sessions/${encodeURIComponent(row.sessionId)}/edit`}
          className="underline-offset-4 hover:underline"
        >
          <bdi dir="auto">{name}</bdi>
        </Link>
        {row.kind === 'call'
          ? ' asked you to call them'
          : row.channel === 'linkedin'
            ? ' asked you to message them'
            : ' asked you to send the details'}
        <span className="text-ink-2 font-normal">
          {'\u00A0'}· {channelLabels[row.channel]}
          {row.bestTime ? ` · ${bestTimeLabels[row.bestTime].toLowerCase()}` : ''}
        </span>
      </p>
      <div className="mt-3 flex min-w-0 flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void open()}
          disabled={busy}
          className={buttonStyles({
            className: 'h-auto min-h-11 max-w-full py-2 text-left wrap-anywhere',
          })}
        >
          {row.channel === 'call'
            ? 'Call'
            : row.channel === 'email'
              ? 'Email'
              : row.channel === 'whatsapp'
                ? 'WhatsApp'
                : row.channel === 'linkedin'
                  ? 'Open LinkedIn profile'
                  : 'Text'}{' '}
          {row.channel === 'linkedin' ? '' : row.contact}
        </button>
        {opened ? (
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onDone();
              setBusy(false);
            }}
          >
            {busy ? 'Saving…' : 'Done'}
          </Button>
        ) : null}
      </div>
      {opened ? (
        <p className="text-ink-3 mt-2 text-sm">
          Tap Done after you have {row.channel === 'call' ? 'called' : 'sent it'}. Opening the app
          does not confirm it was sent.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-crit mt-2 text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
