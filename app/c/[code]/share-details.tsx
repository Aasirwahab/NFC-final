'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import styles from '@/app/ui-slice.module.css';
import { ApiError, apiSend } from '@/lib/http/client';

/**
 * "Share your details" on a card's portfolio (T-030): the card first, the exchange
 * second, never a wall. Name and work email are required; phone, company and a note are
 * optional. The details go to the card's owner as a lead (POST /api/landing/[code]/share).
 * The consent line sits beside the button, so tapping Share is the agreement.
 */
export function ShareDetails({
  code,
  first,
  start,
  separate = false,
}: {
  code: string;
  first: string;
  separate?: boolean;
  /** Carried over from the one-field capture when this card needs the fuller form. */
  start?: {
    kind: 'email' | 'phone';
    contact: string;
    name?: string;
    company?: string;
    note?: string;
  };
}) {
  const id = useId();
  const [open, setOpen] = useState(Boolean(start));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const confirmation = useRef<HTMLParagraphElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const started = Boolean(start);
  const named = Boolean(start?.name);
  const missing = [...(named ? [] : ['name']), ...(start?.kind === 'phone' ? ['email'] : [])].join(
    ' and ',
  );

  // The visitor has just tapped a button: take them to the field that is still missing.
  useEffect(() => {
    if (started) (named ? emailField : nameField).current?.focus();
  }, [started, named]);

  // Move focus to the confirmation so a screen reader announces it.
  useEffect(() => {
    if (done) confirmation.current?.focus();
  }, [done]);

  async function submit(form: HTMLFormElement) {
    if (submitting.current) return;
    const data = new FormData(form);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await apiSend(
        `/api/landing/${encodeURIComponent(code)}/share${separate ? '?separate=1' : ''}`,
        'POST',
        {
          name: value('name'),
          email: value('email'),
          phone: value('phone') || undefined,
          company: value('company') || undefined,
          note: value('note') || undefined,
          consent: true,
          hp: value('hp') || undefined,
        },
      );
      setDone(true);
      setOpen(false);
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : 0;
      setError(
        status === 400
          ? 'Check your name and email address, and check the mobile number if you add one.'
          : status === 429
            ? 'Too many attempts. Please try again later.'
            : status === 403
              ? 'This is your own card, so there is nobody to send details to.'
              : status === 409
                ? 'Reload this page to check your shared details.'
                : 'We couldn’t confirm the save. Your details are still here. Try again when connected.',
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={styles.shareCard} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={styles.shareTitle}>
        {start ? 'One more step' : 'Share your details'}
      </h2>
      {done ? (
        <p ref={confirmation} tabIndex={-1} className={styles.shareDone} role="status">
          Thank you. {first} has your details.
        </p>
      ) : start ? (
        <p className={styles.shareIntro}>
          {missing
            ? `Add your ${missing} so ${first} knows who to reply to.`
            : `Check your details, then send them to ${first}.`}
        </p>
      ) : (
        <>
          <p className={styles.shareIntro}>
            Leave your name and email and {first} can follow up with you. Shared with {first} only.
            Stored securely.
          </p>
          <button
            type="button"
            className={styles.shareToggle}
            disabled={busy}
            aria-expanded={open}
            aria-controls={`${id}-form`}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Close' : `Share your details with ${first}`}
          </button>
        </>
      )}
      <form
        id={`${id}-form`}
        hidden={!open || done}
        className={styles.shareForm}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
      >
        <fieldset disabled={busy}>
          <legend className="sr-only">Your details</legend>
          {/* Honeypot: invisible and unfocusable for people; scripts fill it and are refused. */}
          <div aria-hidden="true" className={styles.hp}>
            <label htmlFor={`${id}-hp`}>Leave this empty</label>
            <input id={`${id}-hp`} name="hp" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <label htmlFor={`${id}-name`}>Your name</label>
          <input
            ref={nameField}
            id={`${id}-name`}
            name="name"
            defaultValue={start?.name}
            type="text"
            autoComplete="name"
            autoCapitalize="words"
            enterKeyHint="next"
            required
            maxLength={100}
          />
          <label htmlFor={`${id}-email`}>Work email</label>
          <input
            ref={emailField}
            id={`${id}-email`}
            name="email"
            defaultValue={start?.kind === 'email' ? start.contact : undefined}
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            required
            maxLength={254}
          />
          <label htmlFor={`${id}-phone`}>
            Mobile <span>(optional)</span>
          </label>
          <input
            id={`${id}-phone`}
            name="phone"
            defaultValue={start?.kind === 'phone' ? start.contact : undefined}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            enterKeyHint="next"
            maxLength={40}
          />
          <label htmlFor={`${id}-company`}>
            Company <span>(optional)</span>
          </label>
          <input
            id={`${id}-company`}
            name="company"
            defaultValue={start?.company}
            type="text"
            autoComplete="organization"
            enterKeyHint="next"
            maxLength={100}
          />
          <label htmlFor={`${id}-note`}>
            What would you like to talk about? <span>(optional)</span>
          </label>
          <textarea
            id={`${id}-note`}
            name="note"
            defaultValue={start?.note}
            rows={3}
            maxLength={300}
            enterKeyHint="send"
          />
          {error ? (
            <p className={styles.shareError} role="alert">
              {error}
            </p>
          ) : null}
          <p id={`${id}-consent`} className={styles.shareConsent}>
            By tapping Send you agree {first} may contact you using these details. They are kept
            only to follow up with you and handled under data protection law (including GDPR); see
            the <Link href="/privacy">privacy notice</Link>. Ask {first} at any time to delete them.
          </p>
          <button type="submit" className={styles.shareSubmit} aria-describedby={`${id}-consent`}>
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy ? 'Sending…' : `Send to ${first}`}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
