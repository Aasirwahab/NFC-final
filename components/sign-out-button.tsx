'use client';
import { useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { clearPhone, signOutWithDeadline } from '@/lib/capture/phone-owner';
import { forgetScan } from '@/lib/browser/scan-backup';

/**
 * Sign out, and first clear capture drafts kept on this phone: they can hold
 * prospect details and private notes, and must not outlive the session.
 */
export function SignOutButton({
  action,
  buttonClassName,
}: {
  action: () => Promise<void>;
  buttonClassName?: string;
}) {
  const [state, setState] = useState<'ready' | 'offline' | 'busy' | 'retry'>('ready');
  return (
    <form
      className={
        state === 'busy' || state === 'retry'
          ? 'bg-surface fixed inset-0 z-50 grid place-content-center justify-items-center gap-4'
          : undefined
      }
      onSubmit={async (event) => {
        event.preventDefault();
        // Nothing is cleared until there is a chance of signing out.
        if (!navigator.onLine) return setState('offline');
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
        className={
          state === 'ready' && buttonClassName
            ? buttonClassName
            : 'text-ink-3 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 min-h-11 text-[13px] underline underline-offset-2'
        }
      >
        {state === 'ready'
          ? 'Sign out'
          : state === 'busy'
            ? 'Signing out…'
            : state === 'offline'
              ? 'No signal. Try sign out again'
              : 'Couldn’t sign out. Retry'}
      </button>
      {state === 'retry' && (
        <button
          type="button"
          className="text-ink-3 min-h-11 text-[13px] underline underline-offset-2"
          onClick={() => location.reload()}
        >
          Stay signed in
        </button>
      )}
    </form>
  );
}
