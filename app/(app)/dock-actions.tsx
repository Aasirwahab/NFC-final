'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { apiSend } from '@/lib/http/client';
import styles from './signal.module.css';

export function DockActions({ children }: { children: (button: ReactNode) => ReactNode }) {
  const router = useRouter();
  const pendingId = useRef<string | null>(null);
  const created = useRef<string | null>(null);
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function createLead() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!created.current) {
        pendingId.current ??= crypto.randomUUID();
        const { id } = await apiSend<{ id: string }>('/api/sessions', 'POST', {
          session_id: pendingId.current,
        });
        created.current = id;
      }
      router.push(`/sessions/${created.current}/edit`);
    } catch {
      setError(
        created.current
          ? 'Could not open the lead. Tap New lead to try again.'
          : 'Could not create the lead. Tap New lead to try again.',
      );
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {children(
        <button
          type="button"
          className={styles.newLead}
          aria-label="New lead"
          aria-busy={busy}
          onClick={() => void createLead()}
          disabled={busy}
        >
          {busy ? <span aria-hidden="true">…</span> : <Plus size={25} aria-hidden="true" />}
        </button>,
      )}
      {busy ? (
        <span role="status" className={styles.dockStatus}>
          Creating lead…
        </span>
      ) : null}
      {error ? (
        <p role="alert" className={styles.dockError}>
          {error}
        </p>
      ) : null}
    </>
  );
}
