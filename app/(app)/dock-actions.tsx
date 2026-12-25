'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { usePhone } from './phone-shell';
import { cacheCaptureTopics, remember } from '@/lib/capture/phone-owner';
import { createPerson, startPerson } from '@/lib/capture/phone-save';
import { apiSend, NetworkError } from '@/lib/http/client';
import styles from './signal.module.css';

export function DockActions({
  children,
  eventId,
  topics,
  label,
  onCreated,
}: {
  children?: (button: ReactNode) => ReactNode;
  eventId?: string;
  topics?: string[];
  label?: string;
  onCreated?: () => Promise<void>;
}) {
  const filed = useRef(false);
  const router = useRouter();
  const phone = usePhone();
  const pending = useRef<ReturnType<typeof startPerson> | null>(null);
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
        if (!phone) throw new Error();
        pending.current ??= startPerson(phone.owner, eventId);
        remember(phone.owner);
        if (eventId && topics) cacheCaptureTopics(phone.owner, topics, eventId);
        const result = await createPerson(pending.current);
        if (!result) {
          phone.open(pending.current);
          pending.current = null;
          return;
        }
        const { id } = result;
        created.current = id;
      }
      if (eventId && !filed.current) {
        await apiSend(
          `/api/sessions/${created.current}/event`,
          'POST',
          { event_id: eventId },
          { timeoutMs: 4000 },
        );
        filed.current = true;
      }
      if (onCreated) await onCreated();
      router.push(
        `/sessions/${created.current}/edit${eventId ? '?captureEvent=' + encodeURIComponent(eventId) : ''}`,
      );
    } catch (error) {
      if (
        error instanceof NetworkError &&
        phone &&
        pending.current &&
        created.current &&
        eventId &&
        !filed.current
      ) {
        phone.open({ ...pending.current, id: created.current });
        pending.current = null;
        created.current = null;
        return;
      }
      setError(
        created.current && eventId && !filed.current
          ? 'Lead saved. Tap Capture someone to retry adding it to this event.'
          : created.current
            ? 'Could not open the lead. Try again.'
            : 'Could not create the lead. Try again.',
      );
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  const button = (
    <button
      type="button"
      className={label ? styles.captureEvent : styles.newLead}
      aria-label={label ?? 'New lead'}
      aria-busy={busy}
      onClick={() => void createLead()}
      disabled={busy}
    >
      {label ?? (busy ? <span aria-hidden="true">…</span> : <Plus size={24} aria-hidden="true" />)}
    </button>
  );

  return (
    <>
      {children ? children(button) : button}
      {busy ? (
        <span role="status" className={label ? styles.inlineActionStatus : styles.dockStatus}>
          Creating lead…
        </span>
      ) : null}
      {error ? (
        <p role="alert" className={label ? styles.inlineActionError : styles.dockError}>
          {error}
        </p>
      ) : null}
    </>
  );
}
