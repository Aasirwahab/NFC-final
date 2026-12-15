'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiSend } from '@/lib/http/client';

export function RestoreProspect({ id }: { id: string }) {
  const router = useRouter();
  const [state, setState] = useState<'ready' | 'restoring' | 'restored' | 'error'>('ready');

  async function restore() {
    setState('restoring');
    try {
      await apiSend(`/api/prospect-removals/${id}/restore`, 'POST', {});
      setState('restored');
      router.refresh();
    } catch {
      setState('error');
    }
  }

  return (
    <>
      <button
        type="button"
        className="ml-2 min-h-11 font-medium underline underline-offset-2"
        onClick={restore}
        disabled={state === 'restoring' || state === 'restored'}
      >
        {state === 'restoring' ? 'Restoring…' : state === 'restored' ? 'Restored' : 'Restore'}
      </button>
      {state === 'error' ? (
        <p role="alert" className="text-crit">
          Couldn’t restore the page. The restore window may have ended.
        </p>
      ) : null}
    </>
  );
}
