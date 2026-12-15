'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { apiSend } from '@/lib/http/client';
import { announceConfirmedName } from './lead-form-bridge';

export const confirmedNote = (name: string) =>
  `Confirmed. Name set to ${name}. Their page will be rewritten.`;

/** "Yes, that's them": for a close name match, the server takes the profile's spelling. */
export function ConfirmAboutThem({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError('');
    const startedAt = Date.now();
    try {
      const res = await apiSend<{ name: string }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/profile`,
        'POST',
      );
      announceConfirmedName(sessionId, res.name, startedAt);
      setDone(res.name);
      router.refresh();
    } catch {
      setError('Could not confirm. It may have been removed.');
      setBusy(false);
    }
  }

  if (done !== null) {
    return (
      <p role="status" className="bg-ok-bg text-ok rounded-lg px-3 py-2 text-sm font-medium">
        {confirmedNote(done)}
      </p>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" size="sm" className="min-h-11" disabled={busy} onClick={confirm}>
        Yes, that&apos;s them
      </Button>
      {error ? (
        <p role="alert" className="text-crit text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
