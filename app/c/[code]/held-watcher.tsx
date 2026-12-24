'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { pollDelay } from '@/lib/browser/poll-delay';
import { apiGet } from '@/lib/http/client';
import { isTyping } from '@/lib/landing/focus-action';

// Ten seconds, then twenty once the rep has plainly been busy for five minutes.
const POLL_STEPS = [
  [0, 10_000],
  [5 * 60_000, 20_000],
] as const;
const GIVE_UP_MS = 20 * 60_000;

/**
 * Refresh the holding page after approval, or the portfolio once the rep's note exists
 * ('writing'). On a Phone Card portfolio, offer the next page without closing a
 * prospect's in-progress details form.
 */
export function HeldWatcher({
  code,
  waitingFor = 'held',
}: {
  code: string;
  waitingFor?: 'held' | 'portfolio' | 'writing';
}) {
  const router = useRouter();
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const startedAt = Date.now();
    let poll: ReturnType<typeof setTimeout>;
    const next = () => {
      if (cancelled) return;
      poll = setTimeout(() => void check(), pollDelay(Date.now() - startedAt, POLL_STEPS));
    };
    const check = async () => {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') return next();
      try {
        // Status only: no prospect data crosses this wire.
        const { status } = await apiGet<{ status: string }>(
          `/api/landing/${encodeURIComponent(code)}/status`,
        );
        if (!cancelled && status !== waitingFor) {
          if (waitingFor === 'portfolio') setAvailable(true);
          else if (isTyping()) return next();
          else router.refresh();
          return;
        }
      } catch {
        // Offline or refused: leave the current page in place.
      }
      next();
    };
    next();
    const giveUp = setTimeout(() => {
      cancelled = true;
      clearTimeout(poll);
    }, GIVE_UP_MS);
    return () => {
      cancelled = true;
      clearTimeout(poll);
      clearTimeout(giveUp);
    };
  }, [code, router, waitingFor]);

  return available ? (
    <Button type="button" className="mt-4" onClick={() => router.refresh()}>
      Open your page
    </Button>
  ) : null;
}
