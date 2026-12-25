'use client';

import { useActionState } from 'react';
import styles from '@/app/trust.module.css';
import { acceptInvite, type JoinState } from './actions';

export function JoinForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(acceptInvite, {} as JoinState);
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="token" value={token} />
      {state.error ? (
        <p role="alert" className="text-crit text-sm font-medium">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className={styles.primary} disabled={pending}>
        {pending ? 'Joining…' : 'Join team'}
      </button>
    </form>
  );
}
