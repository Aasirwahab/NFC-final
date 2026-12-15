'use client';

import { CalendarDays, Check, UserPlus } from 'lucide-react';
import styles from '@/app/ui-slice.module.css';
import { apiSend } from '@/lib/http/client';
import { saveLabel } from '@/lib/landing/cta';
import { useCtaChain } from './cta-chain';

/**
 * "Save the rep's contact" (Phase 5). A plain link to a vCard, which both iOS
 * and Android open straight into "Add contact". It is a real, working button —
 * the rule for this page is that nothing on it pretends to work.
 *
 * Once tapped, and when the rep has a calendar, the next step is offered in place
 * (the momentum chain): the page does not claim the contact was stored, only that the
 * card was handed to the phone.
 */
export function SaveContact({
  code,
  repName,
  compact = false,
  primary = false,
  label,
  bookLabel,
  preview = false,
}: {
  code: string;
  repName: string;
  compact?: boolean;
  primary?: boolean;
  /** Overrides the default text. */
  label?: string;
  /** Set when the rep has a calendar on this page: offered right after saving. */
  bookLabel?: string;
  preview?: boolean;
}) {
  const { saved, markSaved, requestBook } = useCtaChain();
  return (
    <>
      <a
        id="page-action-save-contact"
        href={`/c/${code}/contact`}
        onClick={() => {
          if (bookLabel && !preview) markSaved();
        }}
        className={
          primary ? styles.primaryAction : compact ? styles.compactSave : styles.saveContact
        }
      >
        <UserPlus className="h-4 w-4" aria-hidden="true" />
        {label ?? (compact ? 'Save contact' : saveLabel(repName))}
      </a>
      {bookLabel && saved ? (
        <div className={styles.chainNext} role="status">
          <p>
            <Check className="h-4 w-4" aria-hidden="true" /> Sent to your contacts
          </p>
          <button
            type="button"
            className={styles.chainBook}
            onClick={() => {
              requestBook();
              apiSend(`/api/landing/${code}/booking-opened`, 'POST').catch(() => {});
            }}
          >
            <CalendarDays className="h-4 w-4" aria-hidden="true" />
            {bookLabel}
          </button>
        </div>
      ) : null}
    </>
  );
}
