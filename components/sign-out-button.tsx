'use client';
import { useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { clearPhone, signOutWithDeadline } from '@/lib/capture/phone-owner';
import { forgetScan } from '@/lib/browser/scan-backup';

/**
 * Sign out, and first clear capture drafts kept on this phone: they can hold
 * prospect details and private notes, and must not outlive the session.
 */
export function SignOutButton({ action }: { action: () => Promise<void> }) {
  const [state, setState] = useState<'ready' | 'busy' | 'retry'>('ready');
  return (
    <form
      className={
        state === 'ready' ? undefined : 'bg-surface fixed inset-0 z-50 grid place-items-center'
      }
      onSubmit={async (event) => {
        event.preventDefault();
        setState('busy');
        try {
          (window as { insignarClosing?: boolean }).insignarClosing = true;
          await signOutWithDeadline(async () => {
            const cleared = clearPhone();
            try {
              for (const key of Object.keys(localStorage))
                if (key.startsWith('insignar:draft:')) localStorage.removeItem(key);
            } catch {}
            await cleared;

            await forgetScan().catch(() => {});
            if (!navigator.onLine) throw new Error('Offline');
            await action();
          });
        } catch (error) {
          unstable_rethrow(error);
          setState('retry');
        }
      }}
    >
      <button
        type="submit"
        disabled={state === 'busy'}
        className="text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 text-[13px] underline underline-offset-2"
      >
        {state === 'ready'
          ? 'Sign out'
          : state === 'busy'
            ? 'Signing out…'
            : 'Couldn’t sign out. Retry'}
      </button>
    </form>
  );
}
