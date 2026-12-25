'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { QrCode } from 'lucide-react';
import { Button, buttonStyles } from '@/components/ui/button';
import { keepScreenAwake, pollScreenQr } from '@/lib/browser/screen-qr';
import { thinPageNudge, type ScreenQr, type ScreenQrStatus } from '@/lib/cards/screen';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';

export const OFFLINE_DESK_HINT =
  'No camera or NFC? Ask permission to save their name and preferred contact details. Your phone needs a connection.';

/** Low-friction fallback for a prospect who will not tap or scan: the existing manual lead form. */
export function OfflineDesk({ onAddByHand }: { onAddByHand: () => void }) {
  return (
    <div className="flex flex-col gap-2 border-t pt-3 text-left">
      <p className="text-sm">{OFFLINE_DESK_HINT}</p>
      <Button type="button" size="block" variant="ghost" onClick={onAddByHand}>
        Add them by hand
      </Button>
    </div>
  );
}

export function ShowQr({
  label = 'Phone Card',
  variant = 'primary',
  iconClassName,
}: {
  label?: string;
  iconClassName?: string;
  variant?: 'primary' | 'secondary';
} = {}) {
  const router = useRouter();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const issuing = useRef<Promise<ScreenQr> | null>(null);
  const lastIssued = useRef<ScreenQr | null>(null);
  const manualId = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [qr, setQr] = useState<ScreenQr | null>(null);
  const [expired, setExpired] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [setupNeeded, setSetupNeeded] = useState(false);

  async function issue() {
    // A second tap while a code is being issued must not issue (and void) another.
    if (issuing.current || closing) return;
    // Reuse the id only when retrying the same person, never for a fresh QR.
    manualId.current = null;
    setOpen(true);
    setBusy(true);
    setQr(null);
    setExpired(false);
    setSessionId(null);
    setError('');
    setSetupNeeded(false);
    const request = apiSend<ScreenQr>('/api/cards/screen', 'POST', {});
    issuing.current = request;
    try {
      const issued = await request;
      lastIssued.current = issued;
      setQr(issued);
    } catch (caught) {
      if (caught instanceof ApiError && caught.message === 'profile_incomplete') {
        setSetupNeeded(true);
      } else {
        setError(
          caught instanceof ApiError && caught.status === 429
            ? 'Phone Card limit reached. Try again later.'
            : 'Could not show your QR code.',
        );
      }
    } finally {
      issuing.current = null;
      setBusy(false);
    }
  }

  const nudge = thinPageNudge(qr?.gaps);

  async function checkAgain() {
    if (!qr) return;
    setBusy(true);
    setError('');
    try {
      const result = await apiGet<ScreenQrStatus>(`/api/cards/screen/${qr.code}`);
      if (result.status === 'scanned') setSessionId(result.sessionId);
    } catch {
      setError('Could not check for a scan. Try again.');
    } finally {
      setBusy(false);
    }
  }

  // Retires the code on screen. False when a scan won the race (the sheet then shows "Add details").
  async function retire() {
    // Closing during issuance must retire the code that is still on its way.
    const current = (await issuing.current?.catch(() => null)) ?? lastIssued.current;
    if (current && !sessionId) {
      // A prospect may be mid-scan: look first, and only void a card nobody has bound.
      const url = `/api/cards/screen/${current.code}`;
      const scanned = async () => {
        const result = await apiGet<ScreenQrStatus>(url);
        if (result.status !== 'scanned') return false;
        setSessionId(result.sessionId);
        return true;
      };
      if (await scanned()) return false;
      const voided = await apiSend<{ closed: boolean }>(url, 'DELETE');
      if (!voided.closed && (await scanned())) return false;
    }
    lastIssued.current = null;
    return true;
  }

  // The prospect will not scan (no camera, no NFC, no signal): retire the code and open the
  // same manual lead form New lead uses, so the rep types the few details themselves.
  async function addByHand() {
    if (closing) return;
    setClosing(true);
    setError('');
    try {
      if (!(await retire())) return;
      setQr(null);
      manualId.current ??= crypto.randomUUID();
      const { id } = await apiSend<{ id: string }>('/api/sessions', 'POST', {
        session_id: manualId.current,
      });
      manualId.current = null;
      setOpen(false);
      router.push(`/sessions/${id}/edit`);
    } catch {
      setError(
        'Could not confirm the lead. Retry Add them by hand for this person, or check People before starting another.',
      );
    } finally {
      setClosing(false);
    }
  }

  // `next`: where to go once the code is retired. A scan that won the race keeps the sheet open on "Add details".
  async function close(next?: string) {
    if (closing) return;
    setClosing(true);
    try {
      if (!(await retire())) return;
      setOpen(false);
      if (next) router.push(next);
      else router.refresh();
    } catch {
      setError('Could not close this QR code. Try Close again.');
    } finally {
      setClosing(false);
    }
  }

  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  useEffect(() => {
    if (open && qr && !expired && !sessionId && !closing) return keepScreenAwake();
  }, [open, qr, expired, sessionId, closing]);

  useEffect(() => {
    if (!open || !qr || sessionId || closing) return;
    return pollScreenQr(qr.code, {
      expiresAt: Date.parse(qr.expiresAt),
      onScanned: setSessionId,
      onExpired: () => setExpired(true),
    });
  }, [open, qr, sessionId, closing]);

  return (
    <>
      {iconClassName ? (
        <button
          type="button"
          className={iconClassName}
          aria-label={label}
          aria-haspopup="dialog"
          onClick={() => void issue()}
        >
          <QrCode size={20} aria-hidden="true" />
        </button>
      ) : (
        <Button type="button" variant={variant} className="shrink-0" onClick={() => void issue()}>
          <QrCode size={20} aria-hidden="true" />
          {label}
        </Button>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          void close();
        }}
        className="bg-bg text-ink fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto border-0 px-5 pt-[max(1rem,env(safe-area-inset-top))]"
      >
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col text-center">
          <div className="flex flex-1 flex-col items-center justify-center gap-4 py-4">
            <h2 id={titleId} className="text-2xl font-semibold">
              Phone Card
            </h2>
            <p className="text-lg font-medium" role="status">
              {closing
                ? 'Closing…'
                : sessionId
                  ? 'Scanned'
                  : busy
                    ? qr
                      ? 'Checking for a scan…'
                      : 'Getting your QR code ready…'
                    : expired
                      ? 'This QR code has expired.'
                      : qr
                        ? 'Scan to save my contact'
                        : null}
            </p>
            {qr && !sessionId && !expired && !closing ? (
              <div
                role="img"
                aria-label="Phone Card QR code"
                className="w-full max-w-88 overflow-hidden rounded-xl bg-white [&_svg]:block [&_svg]:h-auto [&_svg]:w-full"
                dangerouslySetInnerHTML={{ __html: qr.svg }}
              />
            ) : null}
            {error && !closing ? <p role="alert">{error}</p> : null}
            {setupNeeded ? (
              <Link href="/settings" className="underline underline-offset-2">
                Add your name in Setup first
              </Link>
            ) : null}
          </div>
          <div className="bg-bg sticky bottom-0 flex flex-col gap-2 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {nudge && !sessionId && !closing ? (
              <p className="text-sm">
                <button
                  type="button"
                  className="text-left underline underline-offset-2"
                  onClick={() => void close('/settings/card')}
                >
                  {nudge}
                </button>
              </p>
            ) : null}
            {sessionId ? (
              <Link
                href={`/sessions/${sessionId}/edit`}
                className={buttonStyles({ size: 'block' })}
              >
                Add details
              </Link>
            ) : null}
            {!sessionId && !closing && (expired || (error && !qr)) ? (
              <Button size="block" disabled={busy} onClick={() => void issue()}>
                {expired ? 'Show a new QR code' : 'Try again'}
              </Button>
            ) : null}
            {expired && !sessionId && !closing ? (
              <Button variant="ghost" disabled={busy} onClick={() => void checkAgain()}>
                Check again
              </Button>
            ) : null}
            {!sessionId && !closing ? <OfflineDesk onAddByHand={() => void addByHand()} /> : null}
            <Button
              type="button"
              size="block"
              variant="secondary"
              disabled={closing}
              onClick={() => void close()}
            >
              {sessionId ? 'Done' : 'Close'}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
