'use client';

import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { useId, useRef } from 'react';
import styles from '../signal.module.css';

type EventLink = { id: string; name: string };

export function EventSheet({
  current,
  others,
  live,
  over,
}: {
  current?: EventLink;
  others: EventLink[];
  live: boolean;
  over: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const following = useRef(false);
  function followLink() {
    following.current = true;
    dialog.current?.close();
  }
  const titleId = useId();
  const dialogId = useId();

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.eventButton}
        aria-haspopup="dialog"
        aria-controls={dialogId}
        onClick={(event) => {
          following.current = false;
          // Let this sheet choose the restoration target, rather than the browser.
          event.currentTarget.blur();
          dialog.current?.showModal();
        }}
      >
        {live ? <span className={styles.stripDotLive} aria-hidden="true" /> : null}
        <bdi>{current?.name || 'No event today'}</bdi>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <dialog
        ref={dialog}
        id={dialogId}
        aria-labelledby={titleId}
        className={styles.eventSheet}
        onClose={() => {
          if (!following.current) trigger.current?.focus();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <div className={styles.eventSheetBody}>
          <div className={styles.boardHeader}>
            <h2 id={titleId}>Events</h2>
            <button
              type="button"
              className={styles.sheetClose}
              onClick={() => dialog.current?.close()}
            >
              Close
            </button>
          </div>
          {current ? (
            <Link
              href={`/events/${current.id}/results`}
              className={styles.eventSheetLink}
              onNavigate={followLink}
            >
              <span>
                <bdi>{current.name}</bdi>
                {over ? ' · Event over' : null}
              </span>
              <strong>Details</strong>
            </Link>
          ) : null}
          {others.map(({ id, name }) => (
            <Link
              key={id}
              href={`/events/${id}/results`}
              className={styles.eventSheetLink}
              onNavigate={followLink}
            >
              <bdi>{name}</bdi>
            </Link>
          ))}
          <Link href="/events" className={styles.eventSheetLink} onNavigate={followLink}>
            All events
          </Link>
          <Link href="/events/new" className={styles.eventSheetLink} onNavigate={followLink}>
            Start new event
          </Link>
        </div>
      </dialog>
    </>
  );
}
