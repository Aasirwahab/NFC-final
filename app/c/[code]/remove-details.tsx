'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { apiSend } from '@/lib/http/client';
import styles from '@/app/ui-slice.module.css';
import { RemovedCard } from './removed-card';

export type RemovalScope = 'session' | 'pending' | 'request' | 'lead';
type Step =
  | 'idle'
  | 'confirm'
  | 'busy'
  | 'done'
  | 'pending'
  | 'request_done'
  | 'lead_done'
  | 'unproven'
  | 'error';

/**
 * What the page shows after a removal. The prospect's page (session, pending) is covered by
 * a modal confirmation: it still holds their name and pitch, and a reload is the ordinary
 * not-found, because the server tells nobody but the rep that a removal happened
 * (lib/db/landing.ts). A withdrawn request refreshes the page, which stays. The visitor's
 * own shared details on the rep's portfolio (lead) get a line of text: the page stays.
 */
export function afterRemoval(
  removed: boolean | undefined,
  scope: RemovalScope | undefined,
): { step: Step; refresh: boolean } {
  if (!removed) return { step: 'unproven', refresh: false };
  if (scope === 'request') return { step: 'request_done', refresh: true };
  if (scope === 'lead') return { step: 'lead_done', refresh: false };
  return { step: scope === 'pending' ? 'pending' : 'done', refresh: false };
}

/** A true modal: the page behind it is inert, and focus starts on the confirmation. */
function RemovedModal({ note }: { note: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const node = dialog.current;
    if (!node || node.open) return;
    node.showModal();
    node.querySelector<HTMLElement>(`[id="${headingId}"]`)?.focus();
  }, [headingId]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      className={styles.removedModal}
      // There is nothing to go back to: the details are gone.
      onCancel={(event) => event.preventDefault()}
    >
      <RemovedCard note={note} headingId={headingId} />
    </dialog>
  );
}

/**
 * "Remove my details": the prospect deleting the record made about them, without
 * emailing anyone. Ask for confirmation before hiding or deleting the record.
 */
export function RemoveDetails({ code, compact = false }: { code: string; compact?: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>('idle');

  async function remove() {
    setStep('busy');
    try {
      const result = await apiSend<{ removed?: boolean; scope?: RemovalScope }>(
        `/api/landing/${code}/remove`,
        'POST',
        {},
      );
      const next = afterRemoval(result?.removed, result?.scope);
      setStep(next.step);
      if (next.refresh) router.refresh();
    } catch {
      setStep('error');
    }
  }

  if (step === 'pending' || step === 'done') {
    return (
      <RemovedModal
        note={
          step === 'pending'
            ? 'Your details are hidden. They are scheduled for deletion after seven days.'
            : 'Done. Your details have been removed and this page no longer shows them.'
        }
      />
    );
  }

  if (step === 'lead_done') {
    return (
      <p role="status" className="text-ink mt-4 text-[13px]">
        Done. The details you shared on this card have been removed.
      </p>
    );
  }

  if (step === 'request_done') {
    return (
      <p role="status" className="text-ink mt-4 text-[13px]">
        Done. Your call-back request and the contact details you gave with it have been removed.
      </p>
    );
  }

  if (step === 'unproven') {
    return (
      <p role="status" className="text-ink mt-4 text-[13px]">
        We can&rsquo;t confirm from this browser that these details are yours, so nothing was
        removed.{' '}
        <a href="/privacy" className="underline underline-offset-2">
          Ask for removal on the Privacy page
        </a>
        .
      </p>
    );
  }

  if (step === 'confirm' || step === 'busy' || step === 'error') {
    return (
      <div className="mt-4 text-[13px]">
        <p className="text-ink-2">
          Remove my details? They will be hidden right away. If you only opened the card, the rep
          can restore the page within seven days.
        </p>
        {step === 'error' ? (
          <p role="alert" className="text-crit mt-1">
            That did not work. Try again, or email us from the Privacy page.
          </p>
        ) : null}
        <div className="mt-2 flex flex-wrap gap-x-4">
          <button
            type="button"
            onClick={remove}
            disabled={step === 'busy'}
            className="text-crit inline-flex min-h-11 items-center font-medium underline underline-offset-2"
          >
            {step === 'busy' ? 'Removing…' : 'Yes, remove my details'}
          </button>
          <button
            type="button"
            onClick={() => setStep('idle')}
            className="[@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 inline-flex min-h-11 items-center underline underline-offset-2"
          >
            Keep them
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={compact ? undefined : 'mt-2'}>
      <button
        type="button"
        onClick={() => setStep('confirm')}
        className="[@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 inline-flex min-h-11 items-center underline underline-offset-2"
      >
        Remove my details
      </button>
      <p className={compact ? 'sr-only' : 'text-ink-3 text-[12px] normal-case'}>
        Removal only works in the browser you opened this page in. From another device, use the
        Privacy page.
      </p>
    </div>
  );
}
