'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getCalApi } from '@calcom/embed-react';
import { CalCalendar } from '@/components/cal-calendar';
import type { BookingLink } from '@/lib/booking/link';
import { isPlausibleEmail } from '@/lib/capture/card-fields';
import { captureOptions, type CurrentEdit } from '@/lib/capture/phone-save';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';
import s from './session.module.css';

export type BookingPerson = { link: BookingLink; name: string; email: string };
export type BookingUpdate = { reachable?: true; booked?: true };

export function BookNow({
  owner,
  id,
  person,
  onNext,
  onSaved,
}: {
  owner: string;
  id: string;
  person: BookingPerson;
  onNext: () => Promise<void>;
  onSaved: (update: BookingUpdate) => void;
}) {
  const [step, setStep] = useState<
    'pick' | 'email' | 'cal' | 'external' | 'confirm' | 'marking' | 'retry' | 'booked'
  >(person.link.kind === 'external' && person.email ? 'external' : 'pick');
  const [email, setEmail] = useState(person.email);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState<'dark' | 'light'>();
  const dialog = useRef<HTMLDialogElement>(null);
  const dismissed = useRef(false);
  const pending = useRef(false);
  const opened = useRef(false);
  const marked = useRef(false);
  const drag = useRef<number | null>(null);
  const path = '/api/sessions/' + id;
  const first = person.name.split(/\s+/)[0] || 'them';
  const title = step === 'booked' ? 'Booked with' : 'Book with';

  useLayoutEffect(() => {
    const modal = dialog.current;
    dismissed.current = false;
    modal?.showModal();
    return () => {
      dismissed.current = true;
      modal?.close();
    };
  }, []);

  function next() {
    if (dismissed.current) return;
    dismissed.current = true;
    dialog.current?.close();
    void onNext();
  }

  function calendar(address: string) {
    setEmail(address);
    if (person.link.kind === 'cal') {
      const repTheme = dialog.current?.closest('[data-theme]')?.getAttribute('data-theme');
      setTheme(repTheme === 'dark' || repTheme === 'light' ? repTheme : undefined);
      setStep('cal');
    } else {
      setStep('external');
    }
  }

  async function saveEmail() {
    if (dismissed.current || pending.current) return;
    const address = input.trim();
    if (!isPlausibleEmail(address)) return setError('Enter a valid email address.');
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const options = captureOptions(owner);
      const { current } = await apiGet<{ current: CurrentEdit }>(path, options);
      const { details_revision, ...details } = current;
      const existing = details.prospect_email?.trim();
      if (!existing) {
        await apiSend(
          path,
          'PATCH',
          {
            ...details,
            prospect_email: address,
            // A calendar address is not an agreement to receive follow-up email.
            capture_run: true,
            offline: { expected_revision: details_revision, save_id: crypto.randomUUID() },
          },
          options,
        );
      }
      onSaved({ reachable: true });
      if (!dismissed.current) calendar(existing || address);
    } catch (caught) {
      if (!dismissed.current) {
        setError(
          caught instanceof ApiError && caught.code === 'duplicate_lead'
            ? 'That email is on another saved person.'
            : caught instanceof ApiError && caught.code === 'lead_changed'
              ? 'Their details changed. Try again.'
              : 'Could not save the email. Try again.',
        );
      }
    } finally {
      pending.current = false;
      if (!dismissed.current) setBusy(false);
    }
  }

  async function markBooked() {
    if (dismissed.current || pending.current || marked.current) return;
    pending.current = true;
    setError('');
    setStep('marking');
    try {
      await apiSend(path + '/booked', 'POST', {}, captureOptions(owner));
      marked.current = true;
      onSaved({ booked: true });
      if (!dismissed.current) setStep('booked');
    } catch {
      if (!dismissed.current) {
        setError('Could not mark booked.');
        setStep('retry');
      }
    } finally {
      pending.current = false;
    }
  }

  function openCalendar() {
    if (dismissed.current || opened.current || person.link.kind !== 'external') return;
    opened.current = true;
    window.open(person.link.href, '_blank', 'noopener,noreferrer');
    setStep('confirm');
  }

  const nextButton = (
    <button className={step === 'booked' ? s.primary : s.pill} type="button" onClick={next}>
      Next person
    </button>
  );
  return (
    <div className={s.root}>
      <dialog
        ref={dialog}
        className={`${s.sheet} ${s.bookNow}`}
        data-calendar={step === 'cal' || undefined}
        aria-labelledby="capture-book-title"
        onCancel={(event) => {
          event.preventDefault();
          next();
        }}
        onClose={(event) => {
          if (!event.currentTarget.open) next();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) next();
        }}
      >
        <div className={s.stack}>
          <div
            className={s.bookHandle}
            aria-hidden="true"
            onPointerDown={(event) => {
              drag.current = event.clientY;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerUp={(event) => {
              if (drag.current !== null && event.clientY - drag.current > 48) next();
              drag.current = null;
            }}
            onPointerCancel={() => (drag.current = null)}
          />
          <strong id="capture-book-title" role={step === 'booked' ? 'status' : undefined}>
            {step === 'confirm' ? (
              'Did you book it?'
            ) : (
              <>
                {title} <bdi>{first}</bdi>
              </>
            )}
          </strong>
          {error && <p role="alert">{error}</p>}
          {step === 'pick' && (
            <button
              className={s.primary}
              type="button"
              onClick={() => (email ? calendar(email) : setStep('email'))}
            >
              Pick a time
            </button>
          )}
          {step === 'external' && (
            <button className={s.primary} type="button" onClick={openCalendar}>
              Open calendar
            </button>
          )}
          {step === 'email' && (
            <form
              className={s.stack}
              onSubmit={(event) => {
                event.preventDefault();
                void saveEmail();
              }}
            >
              <label htmlFor="booking-email">Their email</label>
              <input
                id="booking-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                required
                disabled={busy}
                value={input}
                onChange={(event) => setInput(event.target.value)}
              />
              <button className={s.primary} type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Continue'}
              </button>
            </form>
          )}
          {step === 'confirm' ? (
            <>
              <button className={s.primary} type="button" onClick={markBooked}>
                Yes, booked
              </button>
              <button className={s.pill} type="button" onClick={next}>
                Not yet
              </button>
            </>
          ) : (
            <>
              {step === 'marking' && <p role="status">Marking…</p>}
              {step === 'retry' && (
                <button className={s.primary} type="button" onClick={markBooked}>
                  Try again
                </button>
              )}
              {nextButton}
            </>
          )}
          {step === 'cal' && person.link.kind === 'cal' && (
            <CaptureCalendar
              id={id}
              person={person}
              email={email}
              theme={theme}
              onBooked={markBooked}
            />
          )}
        </div>
      </dialog>
    </div>
  );
}

function CaptureCalendar({
  id,
  person,
  email,
  theme,
  onBooked,
}: {
  id: string;
  person: BookingPerson;
  email: string;
  theme?: 'dark' | 'light';
  onBooked: () => void;
}) {
  const [namespace] = useState(() => 'capture-' + crypto.randomUUID());
  const booked = useRef(onBooked);
  useLayoutEffect(() => {
    booked.current = onBooked;
  }, [onBooked]);
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void getCalApi({ namespace })
      .then((cal) => {
        if (!active) return;
        const send = cal as unknown as (...args: unknown[]) => void;
        const listener = {
          action: 'bookingSuccessful',
          callback: () => {
            if (!active) return;
            active = false;
            booked.current();
          },
        };
        send('on', listener);
        // Two people are looking at one phone: the dates first, not the event's description.
        send('ui', { hideEventTypeDetails: true });
        unsubscribe = () => send('off', listener);
      })
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [namespace]);
  if (person.link.kind !== 'cal') return null;
  return (
    <div className={s.bookCalendar}>
      <CalCalendar
        link={person.link}
        sessionId={id}
        namespace={namespace}
        name={person.name}
        email={email}
        config={theme ? { theme } : undefined}
      />
    </div>
  );
}
