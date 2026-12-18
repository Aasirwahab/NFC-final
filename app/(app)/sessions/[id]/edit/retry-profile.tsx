'use client';
import { useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, apiSend } from '@/lib/http/client';

export function RetryProfile({
  sessionId,
  expected,
  retry,
}: {
  sessionId: string;
  expected: string;
  retry: boolean;
}) {
  const router = useRouter();
  const lock = useRef(false);
  const [state, setState] = useState<'idle' | 'busy' | 'queued'>('idle');
  const [message, setMessage] = useState('');
  async function start() {
    if (lock.current) return;
    lock.current = true;
    setMessage('');
    setState('busy');
    try {
      await apiSend('/api/sessions/' + encodeURIComponent(sessionId) + '/profile/retry', 'POST', {
        expected,
      });
      setState('queued');
      router.refresh();
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setMessage(
        status === 429
          ? 'Too many lookups. Try later.'
          : status === 409
            ? 'No new lookup started. Check the saved link and wait a minute before retrying.'
            : 'Could not confirm the lookup. Refresh to check its status.',
      );
      lock.current = false;
      setState('idle');
    }
  }
  if (state === 'queued') return <p role="status">Lookup queued. Checking the saved profile…</p>;
  return (
    <div className="mb-3 text-sm">
      <button
        type="button"
        className="min-h-11 underline underline-offset-2"
        onClick={start}
        disabled={state === 'busy'}
      >
        {state === 'busy'
          ? 'Starting…'
          : retry
            ? 'Retry saved LinkedIn profile'
            : 'Look up saved LinkedIn profile'}
      </button>
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
