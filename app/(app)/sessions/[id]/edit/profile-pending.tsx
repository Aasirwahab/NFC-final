'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { startPitchRefresh } from './pitch-refresh';

export function ProfilePending() {
  const router = useRouter();
  useEffect(() => startPitchRefresh('queued', () => router.refresh()), [router]);
  return (
    <p role="status" className="text-ink-2 my-4 text-sm">
      Looking up their LinkedIn…
    </p>
  );
}
