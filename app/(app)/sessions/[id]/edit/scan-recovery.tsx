'use client';
import { useEffect, useState } from 'react';
import {
  available,
  restoreScan,
  keepScan,
  forgetScan,
  type Backup,
} from '@/lib/browser/scan-backup';

export function ScanRecovery({
  sessionId,
  file,
  profile,
  onRetry,
  scanning,
}: {
  sessionId: string;
  file: File | null;
  profile: boolean;
  scanning: boolean;
  onRetry: (file: File, profile: boolean) => void;
}) {
  const [saved, setSaved] = useState<Backup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void restoreScan(sessionId)
        .then((row) => {
          if (active) setSaved(row);
        })
        .catch(() => {
          if (active) setSaved(null);
        });
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [sessionId]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(
      () => {
        setSaved(null);
        void restoreScan(sessionId).catch(() => {});
      },
      Math.max(0, saved.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [sessionId, saved]);
  async function update(action: 'keep' | 'delete' | 'retry') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'keep' && file) {
        setSaved(await keepScan(sessionId, file, profile));
      }
      if (action === 'delete') {
        await forgetScan(sessionId);
        setSaved(null);
      }
      if (action === 'retry') {
        const current = available((await restoreScan(sessionId)) ?? undefined);
        if (!current) {
          setSaved(null);
          setError('Backup expired or removed.');
          return;
        }
        onRetry(new File([current.image], 'scan.jpg', { type: 'image/jpeg' }), current.profile);
      }
    } catch {
      setError('Could not access the backup. Check browser storage and try again.');
    } finally {
      setBusy(false);
    }
  }
  if (!file && !saved && !error) return null;
  return (
    <fieldset disabled={busy || scanning} className="my-2 text-sm">
      {saved ? (
        <>
          <p>
            Backup on this browser until {new Date(saved.expires).toLocaleString()}. Retrying may
            send this image to the AI reader.
          </p>
          <button
            type="button"
            className="mr-4 min-h-11 underline"
            onClick={() => void update('retry')}
          >
            Retry saved scan
          </button>
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => void update('delete')}
          >
            Delete backup
          </button>
        </>
      ) : file ? (
        <>
          <p>
            Only keep a copy with permission on a private device. It expires after 24 hours and is
            cleared when the app next checks storage.
          </p>
          <button type="button" className="min-h-11 underline" onClick={() => void update('keep')}>
            Keep failed scan on this device for 24 hours
          </button>
        </>
      ) : null}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
