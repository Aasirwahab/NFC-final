'use client';

import { useEffect, useRef, useState } from 'react';
import { ProspectContactForm } from '@/components/prospect-contact-form';
import ui from '@/app/ui-slice.module.css';
import { answerLine, contactFormFields, type ContactForm } from '@/lib/domain/contact-form-view';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';
import { ShareDetails } from './share-details';

/** The rep's own questions have no field in the fuller form, so their answers go in the note. */
export function carryOver(config: ContactForm, values: Record<string, string>, first: string) {
  const contact = (values.contact ?? '').trim();
  const note = contactFormFields(config, first)
    .filter(({ key }) => !['contact', 'name', 'company'].includes(key) && values[key]?.trim())
    .map(({ key, label }) => {
      const value = values[key]!.trim();
      return key === 'message' ? value : answerLine({ label, value });
    })
    .join('\n')
    .slice(0, 300);
  return {
    kind: contact.includes('@') ? ('email' as const) : ('phone' as const),
    contact,
    name: values.name?.trim(),
    company: values.company?.trim(),
    note,
  };
}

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
  const [apart, setApart] = useState(false);
  const submitting = useRef(false);
  const edited = useRef(false);
  const path = `/api/landing/${encodeURIComponent(code)}/answers`;

  // Is there already a saved submission? Until this answers, show the form for a new one.
  useEffect(() => {
    let active = true;
    void apiGet<{ saved: boolean }>(path)
      .then((state) => {
        // A late GET must not hide typed answers or undo a successful POST.
        if (active && state.saved && !edited.current) setSaved(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [path]);

  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    edited.current = true;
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
      if (reason === 'details_needed') {
        setApart(true);
        return;
      }
      setError(
        reason === 'answers_too_long'
          ? 'Your answers are too long to save. Please shorten them and try again.'
          : status === 400
            ? 'Check your answers and enter an email address or mobile number.'
            : status === 409
              ? 'This page has changed. Reload it and try again.'
              : status === 429
                ? 'Too many attempts. Please try again later.'
                : 'We couldn’t confirm the save. Your answers are still here. Try again when connected.',
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  // This lead is not known to be this visitor's: the fuller form, carrying over what they typed.
  if (apart)
    return <ShareDetails code={code} first={first} start={carryOver(config, values, first)} />;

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
            onChange={(key, value) => {
              edited.current = true;
              setValues((current) => ({ ...current, [key]: value }));
            }}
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
