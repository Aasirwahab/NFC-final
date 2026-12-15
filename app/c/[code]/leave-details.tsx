'use client';

import { useEffect, useRef, useState } from 'react';
import { ProspectContactForm } from '@/components/prospect-contact-form';
import ui from '@/app/ui-slice.module.css';
import type { ContactForm } from '@/lib/domain/contact-form-view';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';

export function LeaveDetails({
  code,
  first,
  config,
  canEdit = true,
}: {
  code: string;
  first: string;
  config: ContactForm;
  canEdit?: boolean;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/api/landing/${encodeURIComponent(code)}/answers`;

  const section = useRef<HTMLElement>(null);

  // Lives inside a collapsed <details>: nothing to show until it opens, so read then.
  useEffect(() => {
    const parent = section.current?.closest('details');
    let active = true;
    let started = false;
    const read = () => {
      if (started || (parent && !parent.open)) return;
      started = true;
      void apiGet<{ saved: boolean }>(path)
        .then((state) => {
          if (active) setSaved(state.saved);
        })
        .catch(() => {});
    };
    read();
    parent?.addEventListener('toggle', read);
    return () => {
      active = false;
      parent?.removeEventListener('toggle', read);
    };
  }, [path]);

  async function submit() {
    setBusy(true);
    setError('');
    const { contact, ...answers } = values;
    try {
      await apiSend(path, 'POST', { contact, answers, consent: true });
      setValues({});
      setSaved(true);
      setOpen(false);
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : 0;
      const reason = caught instanceof ApiError ? caught.message : '';
      setError(
        reason === 'answers_given'
          ? 'Details have already been shared from another browser.'
          : status === 400
            ? 'Check your answers and enter an email address or mobile number.'
            : status === 409
              ? 'This page has changed. Reload it and try again.'
              : status === 429
                ? 'Too many attempts. Please try again later.'
                : 'Could not save your details. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section ref={section} className={ui.shareCard} aria-label="Share your details">
      <h2 className={ui.shareTitle}>Share your details</h2>
      {saved ? (
        <p className={ui.shareDone} role="status">
          Your details were shared with {first}.
        </p>
      ) : (
        <p className={ui.shareIntro}>
          Leave your details and {first} can follow up with you. Shared with {first} only. Stored
          securely; see Privacy.
        </p>
      )}
      {!saved || canEdit ? (
        <button
          type="button"
          className={ui.shareToggle}
          aria-expanded={open}
          aria-controls="leave-details-form"
          disabled={busy}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Close' : saved ? 'Update your details' : `Share your details with ${first}`}
        </button>
      ) : null}
      <form
        id="leave-details-form"
        hidden={!open}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {open ? (
          <ProspectContactForm
            config={config}
            first={first}
            values={values}
            busy={busy}
            onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))}
          />
        ) : null}
        {error ? (
          <p className="text-crit mt-2 text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}
