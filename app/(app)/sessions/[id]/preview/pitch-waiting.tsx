'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { startPitchRefresh } from '../edit/pitch-refresh';

export const PITCH_WAITING_NOTE = 'Writing their pitch. About 30 seconds.';

/** Shown instead of an empty draft while the pitch is written; re-reads the lead until it lands. */
export function PitchWaiting({ status }: { status: string }) {
  const router = useRouter();
  useEffect(() => startPitchRefresh(status, () => router.refresh()), [status, router]);
  return (
    <p role="status" className="text-ink-2 mt-5">
      {PITCH_WAITING_NOTE}
    </p>
  );
}
