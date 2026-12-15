'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { QrCode } from 'lucide-react';
import { Button, buttonStyles } from '@/components/ui/button';
import { keepScreenAwake, pollScreenQr } from '@/lib/browser/screen-qr';
import { thinPageNudge, type ScreenQr, type ScreenQrStatus } from '@/lib/cards/screen';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';

export function ShowQr({
  label = 'Phone Card',
  variant = 'primary',
}: {
  label?: string;
  variant?: 'primary' | 'secondary';
} = {}) {
  const router = useRouter();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const issuing = useRef<Promise<ScreenQr> | null>(null);
  const lastIssued = useRef<ScreenQr | null>(null);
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
    if (issuing.current) return;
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

  // `next`: where to go once the code is retired. A scan that won the race keeps the sheet open on "Add details".
  async function close(next?: string) {
    if (closing) return;
    setClosing(true);
    try {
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
        if (await scanned()) return;
        const voided = await apiSend<{ closed: boolean }>(url, 'DELETE');
        if (!voided.closed && (await scanned())) return;
      }
      lastIssued.current = null;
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
      <Button type="button" variant={variant} className="shrink-0" onClick={() => void issue()}>
        <QrCode size={18} aria-hidden="true" />
        {label}
      </Button>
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
                        ? 'Scan with your camera'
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
