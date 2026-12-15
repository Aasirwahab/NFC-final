'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { apiSend } from '@/lib/http/client';
import { ShowQr } from '@/components/show-qr';
import { DOCK_SLOT } from './dock-slot';
import styles from './signal.module.css';

const noSubscription = () => () => {};
const findSlot = () => document.getElementById(DOCK_SLOT);
const noSlot = () => null;

/**
 * New lead and My QR, rendered into the nav's dock slot. `dock` puts them side by side (an event is
 * on); `header` and `fab` are a round + (in the page header, or floating above the nav) that opens
 * a bottom sheet with the same two actions.
 */
export function DockActions({ mode }: { mode: 'dock' | 'fab' | 'header' }) {
  const router = useRouter();
  const slot = useSyncExternalStore(noSubscription, findSlot, noSlot);
  const sheet = useRef<HTMLDialogElement>(null);
  const pendingId = useRef<string | null>(null);
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function createLead() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    pendingId.current ??= crypto.randomUUID();
    try {
      const { id } = await apiSend<{ id: string }>('/api/sessions', 'POST', {
        session_id: pendingId.current,
      });
      pendingId.current = null;
      router.push(`/sessions/${id}/edit`);
    } catch {
      setError('Could not create the lead. Tap New lead to try again.');
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  if (mode !== 'header' && !slot) return null;

  const newLead = (
    <button
      type="button"
      className={styles.primary}
      onClick={() => void createLead()}
      disabled={busy}
    >
      <Plus size={20} aria-hidden="true" /> {busy ? 'Creating…' : 'New lead'}
    </button>
  );
  const alert = error ? (
    <p role="alert" className="text-crit text-sm">
      {error}
    </p>
  ) : null;

  const sheetUi = (
    <>
      <button
        type="button"
        className={mode === 'header' ? styles.headerPlus : styles.fab}
        aria-label="New lead or My QR"
        aria-haspopup="dialog"
        onClick={() => sheet.current?.showModal()}
      >
        <Plus size={mode === 'header' ? 24 : 26} aria-hidden="true" />
      </button>
      <dialog
        ref={sheet}
        className={styles.sheet}
        aria-label="Add"
        onClick={(event) => {
          if (event.target === event.currentTarget) sheet.current?.close();
        }}
      >
        <div className={styles.sheetActions}>
          {newLead}
          <ShowQr label="My QR" variant="secondary" />
          {alert}
          <button
            type="button"
            className={styles.sheetClose}
            onClick={() => sheet.current?.close()}
          >
            Close
          </button>
        </div>
      </dialog>
    </>
  );
  if (mode === 'header') return sheetUi;

  return createPortal(
    mode === 'dock' ? (
      <>
        <div className={styles.boardActions}>
          {newLead}
          <ShowQr label="My QR" variant="secondary" />
        </div>
        {alert}
      </>
    ) : (
      sheetUi
    ),
    slot!,
  );
}
