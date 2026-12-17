'use client';

import { useEffect, useState } from 'react';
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

  // Is there already a saved submission? Until this answers, show the form for a new one.
  useEffect(() => {
    let active = true;
    void apiGet<{ saved: boolean }>(path)
      .then((state) => {
        if (active) setSaved(state.saved);
      })
      .catch(() => {});
    return () => {
      active = false;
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

  const editing = !saved || open;
  return (
    <section className={ui.shareCard} aria-label="Your details">
      {saved ? (
        <p className={ui.shareDone} role="status">
          Your details were shared with {first}.
        </p>
      ) : null}
      {saved && canEdit ? (
        <button
          type="button"
          className={ui.shareToggle}
          aria-expanded={open}
          aria-controls="leave-details-form"
          disabled={busy}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Close' : 'Update your details'}
        </button>
      ) : null}
      {editing && (!saved || canEdit) ? (
        <form
          id="leave-details-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <ProspectContactForm
            config={config}
            first={first}
            values={values}
            busy={busy}
            onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))}
          />
          {error ? (
            <p className="text-crit mt-2 text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
