'use client';

import { useEffect } from 'react';
import { hasProspectProof } from '@/lib/browser/prospect-seen';
import { apiSend } from '@/lib/http/client';

/** Tells the server this browser opened the card, so it can hold the removal token. */
export function VisitMark({ code }: { code: string }) {
  useEffect(() => {
    // This browser already holds the token: the call could only be a no-op.
    if (hasProspectProof('prospect_visit')) return;
    void apiSend(`/api/landing/${code}/visit`, 'POST', {}).catch(() => undefined);
  }, [code]);
  return null;
}
