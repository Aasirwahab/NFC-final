'use client';

import { useEffect, useRef, useState } from 'react';
import { isPlausibleEmail } from '@/lib/capture/card-fields';
import s from './session.module.css';

export function ShareEmail({
  initial,
  busy,
  error,
  onShare,
  onBack,
}: {
  initial: string;
  busy: boolean;
  error?: string | null;
  onShare: (email: string) => void;
  onBack: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState(initial);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={s.shareEmail}
      aria-labelledby="share-email-title"
      onCancel={(event) => event.preventDefault()}
    >
      <form
        className={s.lead}
        onSubmit={(event) => {
          event.preventDefault();
          const address = email.trim();
          if (!isPlausibleEmail(address)) {
            setInvalid(true);
            return;
          }
          if (!busy) onShare(address);
        }}
      >
        <h1 id="share-email-title">Share your email</h1>
        <label htmlFor="their-email">Your email</label>
        <input
          id="their-email"
          type="email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          required
          value={email}
          disabled={busy}
          onChange={(event) => {
            setEmail(event.target.value);
            setInvalid(false);
          }}
          aria-describedby="share-email-consent"
        />
        <p id="share-email-consent">
          By sharing, you agree that the person you met can email you about your conversation.
        </p>
        {(invalid || error) && (
          <p role="alert">{invalid ? 'Enter a valid email address.' : error}</p>
        )}
        <button className={s.primary} disabled={busy} type="submit">
          {busy ? 'Saving…' : 'Share my email'}
        </button>
        <button className={s.link} disabled={busy} type="button" onClick={onBack}>
          Back to rep
        </button>
      </form>
    </dialog>
  );
}
