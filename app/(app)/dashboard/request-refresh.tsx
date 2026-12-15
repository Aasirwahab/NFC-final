'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { pollRequests } from '@/lib/browser/request-poll';

export const signature = (ids: string[]) => [...new Set(ids)].sort().join(',');

/**
 * Keeps Today honest while it is on screen: the same authenticated, visibility-aware poll the
 * contact inbox used, refreshing the page when the set of open asks changes (a replaced ask counts).
 */
export function RequestRefresh({ requestIds }: { requestIds: string[] }) {
  const router = useRouter();
  const current = signature(requestIds);
  const last = useRef(current);
  useEffect(() => {
    last.current = current;
  }, [current]);
  useEffect(
    () =>
      pollRequests<{ requests: { id: string }[] }>('/api/requests', (value) => {
        const next = signature(value.requests.map((request) => request.id));
        if (next === last.current) return;
        last.current = next;
        router.refresh();
      }),
    [router],
  );
  return null;
}
