'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import type { SiteStatus } from '@/lib/rep/onboarding';
const LOOK_EVERY_MS = 3_000;
const LOOKS = 25;

/** While a website is being read, asks the server again every few seconds, then gives up. */
export function useSiteWatch(status: SiteStatus | undefined) {
  const router = useRouter();
  useEffect(() => {
    if (status !== 'reading') return;
    let looks = 0;
    const timer = setInterval(() => {
      if (++looks > LOOKS) clearInterval(timer);
      else if (!document.hidden) router.refresh();
    }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [status, router]);
}
