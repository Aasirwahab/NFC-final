'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { apiSend } from '@/lib/http/client';
import { instantFromLocalInput } from '@/lib/booking/local-time';

/**
 * For reps whose booking link sends no webhook: say the lead booked, optionally when.
 * Cal.com bookings arrive by themselves and are shown by the server as read-only.
 */
export function MarkBooked({
  sessionId,
  booked,
}: {
  sessionId: string;
  /** The server's view: null = not booked; manual says whether Undo is allowed. */
  booked: { id: string; label: string; manual: boolean } | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [when, setWhen] = useState('');
  const [timeOpen, setTimeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/booked`;

  // The field is read in this browser's zone, which may differ from the profile's.
  const zone = useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => '',
  );

  async function run(method: 'POST' | 'DELETE') {
    setBusy(true);
    setError('');
    try {
      if (method === 'POST') {
        await apiSend(path, 'POST', when ? { startsAt: instantFromLocalInput(when) } : {});
      } else {
        await apiSend(`${path}?booking=${encodeURIComponent(booked?.id ?? '')}`, 'DELETE');
      }
      setWhen('');
      setTimeOpen(false);
      dialog.current?.close();
      router.refresh();
    } catch {
      setError('Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Booking"
      className="grid gap-2"
      data-manual-booking={booked?.manual || undefined}
    >
      {booked ? (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <p
            className="text-ink truncate text-sm font-semibold"
            role="status"
            title={`Booked · ${booked.label}`}
          >
            {booked.manual ? 'Booked' : `Booked · ${booked.label}`}
          </p>
          {booked.manual ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 shrink-0"
              disabled={busy}
              onClick={() => run('DELETE')}
            >
              Undo
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <Button
            variant="secondary"
            onClick={() => {
              setTimeOpen(true);
              dialog.current?.showModal();
            }}
          >
            Mark booked
          </Button>
          <dialog
            ref={dialog}
            aria-label="Mark as booked"
            className="bg-surface text-ink m-auto w-full max-w-sm rounded-2xl p-4 backdrop:bg-black/60"
          >
            <label className={timeOpen ? 'text-ink-2 grid gap-1 text-sm' : 'hidden'}>
              {zone ? `When (optional) · Your time (${zone})` : 'When (optional)'}
              <input
                type="datetime-local"
                value={when}
                onChange={(event) => setWhen(event.target.value)}
                className="border-line bg-surface text-ink h-11 rounded-lg border px-3 text-base"
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy} onClick={() => run('POST')}>
              Mark as booked
            </Button>
            <Button variant="secondary" onClick={() => dialog.current?.close()}>
              Cancel
            </Button>
          </dialog>
        </>
      )}
      {error ? (
        <p role="alert" className="text-crit text-sm">
          {error}
        </p>
      ) : null}
    </section>
  );
}
