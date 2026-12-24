'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { channelLabels, looksLikeRequestContact } from '@/lib/domain/prospect-requests-view';
import type { FollowupChannel } from '@/lib/domain/followup-prefs';
import { ApiError, apiSend } from '@/lib/http/client';
import {
  CAPTURE_CONSENT_VERSION,
  captureConsent,
  captureCopy,
  preferenceChannels,
  type CaptureMode,
  type ContactKind,
} from '@/lib/landing/capture-view';
import styles from './their-page.module.css';
import { ShareDetails } from './share-details';

/**
 * The one-field capture (POST/PATCH /api/landing/[code]/answers/quick): an email or a mobile,
 * one button. Only once that is safely saved does it offer anything else, and all of that is
 * optional. What was typed stays in this browser: the page is never sent anyone's contact.
 */
export function ContactCapture({
  code,
  first,
  mode,
  talked = false,
  channels,
  askName,
  askCompany,
}: {
  code: string;
  first: string;
  mode: CaptureMode;
  /** The rep recorded a conversation, so "what you talked about" is a promise that can be kept. */
  talked?: boolean;
  /** The ways this rep follows up. */
  channels: FollowupChannel[];
  /** False when the rep already has it: never ask for what we know. */
  askName: boolean;
  askCompany: boolean;
}) {
  const id = useId();
  const [kind, setKind] = useState<ContactKind>(
    preferenceChannels('email', channels).length || !preferenceChannels('phone', channels).length
      ? 'email'
      : 'phone',
  );
  const [step, setStep] = useState<'ask' | 'more' | 'done' | 'form'>('ask');
  const [contact, setContact] = useState('');
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [prefers, setPrefers] = useState<FollowupChannel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const receipt = useRef<HTMLParagraphElement>(null);
  const copy = captureCopy(mode, first, talked);
  const path = `/api/landing/${encodeURIComponent(code)}/answers/quick`;

  // Read out the confirmation, and keep the keyboard's place on the page.
  useEffect(() => {
    if (step === 'more' || step === 'done') receipt.current?.focus();
  }, [step]);

  async function send(method: 'POST' | 'PATCH', body: unknown, next: 'more' | 'done') {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await apiSend(path, method, body);
      setStep(next);
    } catch (caught) {
      const reason = caught instanceof ApiError ? caught.message : '';
      const status = caught instanceof ApiError ? caught.status : 0;
      if (reason === 'details_needed') setStep('form');
      else
        setError(
          reason === 'answers_too_long'
            ? 'That is too long to save. Please shorten it and try again.'
            : status === 400
              ? 'Please check that and try again.'
              : status === 409
                ? 'This page has changed. Reload it and try again.'
                : status === 429
                  ? 'Too many attempts. Please try again later.'
                  : status === 403
                    ? 'This is your own card, so there is nobody to send this to.'
                    : 'Not sent yet. Check your connection and try again.',
        );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function submitContact() {
    if (!looksLikeRequestContact(kind === 'email' ? 'email' : 'call', contact)) {
      setError(
        kind === 'email'
          ? 'Please enter an email address, like name@company.com.'
          : 'Please enter your mobile number.',
      );
      return;
    }
    const asks = askName || askCompany || preferenceChannels(kind, channels).length > 1;
    void send(
      'POST',
      { contact: contact.trim(), consent: true, consentVersion: CAPTURE_CONSENT_VERSION },
      asks ? 'more' : 'done',
    );
  }

  // Nobody else's lead to put it on (a card being passed around): the fuller form, started for them.
  if (step === 'form')
    return <ShareDetails code={code} first={first} start={{ kind, contact: contact.trim() }} />;

  const alert = error ? (
    <p id={`${id}-error`} className={styles.error} role="alert">
      {error}
    </p>
  ) : null;

  if (step !== 'ask') {
    const options = preferenceChannels(kind, channels);
    return (
      <section
        className={styles.capture}
        aria-label="Your details"
        data-typing={(step === 'more' && Boolean(name || company || prefers)) || undefined}
      >
        <p ref={receipt} tabIndex={-1} className={styles.captureTitle} role="status">
          {step === 'done'
            ? `Thank you. ${first} has it.`
            : `Done. ${first} has your ${kind === 'email' ? 'email' : 'number'}.`}
        </p>
        {mode === 'swap' ? (
          <a className={styles.quietButton} href={`/c/${code}/contact`}>
            Save {first}&rsquo;s contact
          </a>
        ) : null}
        {step === 'more' ? (
          <form
            className={styles.captureForm}
            onSubmit={(event) => {
              event.preventDefault();
              const more = {
                ...(name.trim() ? { name: name.trim() } : {}),
                ...(company.trim() ? { company: company.trim() } : {}),
                ...(prefers ? { prefers } : {}),
              };
              if (Object.keys(more).length === 0) setStep('done');
              else void send('PATCH', more, 'done');
            }}
          >
            <p className={styles.small}>Optional, if it helps:</p>
            {askName ? (
              <>
                <label htmlFor={`${id}-name`}>Your name</label>
                <input
                  id={`${id}-name`}
                  name="name"
                  type="text"
                  autoComplete="name"
                  autoCapitalize="words"
                  enterKeyHint="next"
                  dir="auto"
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </>
            ) : null}
            {askCompany ? (
              <>
                <label htmlFor={`${id}-company`}>Company</label>
                <input
                  id={`${id}-company`}
                  name="company"
                  type="text"
                  autoComplete="organization"
                  enterKeyHint="done"
                  dir="auto"
                  maxLength={100}
                  value={company}
                  onChange={(event) => setCompany(event.target.value)}
                />
              </>
            ) : null}
            {options.length > 1 ? (
              <div role="group" aria-label={`How should ${first} reach you?`}>
                <span className={styles.label} aria-hidden="true">
                  Best way to reach you
                </span>
                <div className={styles.chips}>
                  {options.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={prefers === option}
                      onClick={() => setPrefers(prefers === option ? null : option)}
                    >
                      {channelLabels[option]}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {alert}
            <button type="submit" className={styles.quietButton} disabled={busy}>
              {busy ? 'Saving…' : 'Done'}
            </button>
          </form>
        ) : null}
      </section>
    );
  }

  return (
    <section
      className={styles.capture}
      data-typing={contact !== '' || undefined}
      aria-labelledby={`${id}-title`}
    >
      <h2 id={`${id}-title`} className={styles.captureTitle}>
        {copy.title}
      </h2>
      <form
        className={styles.captureForm}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submitContact();
        }}
      >
        <div className={styles.labelRow}>
          <label htmlFor={`${id}-contact`}>{kind === 'email' ? 'Your email' : 'Your mobile'}</label>
          <button
            type="button"
            className={styles.switch}
            onClick={() => {
              setKind(kind === 'email' ? 'phone' : 'email');
              setContact('');
              setError('');
            }}
          >
            {kind === 'email' ? 'Use mobile instead' : 'Use email instead'}
          </button>
        </div>
        <input
          // A new field per kind, so the phone switches keyboard and autofill with it.
          key={kind}
          id={`${id}-contact`}
          name={kind === 'email' ? 'email' : 'tel'}
          type={kind === 'email' ? 'email' : 'tel'}
          inputMode={kind === 'email' ? 'email' : 'tel'}
          autoComplete={kind === 'email' ? 'email' : 'tel'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="send"
          dir="ltr"
          required
          maxLength={254}
          placeholder={kind === 'email' ? 'name@company.com' : '+ country code and number'}
          value={contact}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${error ? `${id}-error ` : ''}${id}-consent`}
          onChange={(event) => setContact(event.target.value)}
        />
        {alert}
        <button
          type="submit"
          className={mode === 'note' ? styles.quietButton : styles.mainButton}
          disabled={busy}
          aria-describedby={`${id}-consent`}
        >
          {busy ? 'Sending…' : copy.button}
        </button>
        <p id={`${id}-consent`} className={styles.small}>
          {captureConsent(first)} <Link href="/privacy">Privacy</Link>
        </p>
      </form>
    </section>
  );
}
