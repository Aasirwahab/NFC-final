'use client';

import { useRef, useState } from 'react';
import styles from '@/app/ui-slice.module.css';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { Mail } from 'lucide-react';
import { ApiError, apiSend } from '@/lib/http/client';

/**
 * "Email me this page" (spec §19.2): for the prospect who is not ready to book
 * but does not want to lose the page. They type their own address; the form says
 * plainly that the rep will see it too.
 */
export function EmailMe({ code, repFirstName }: { code: string; repFirstName: string }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [linkedin, setLinkedin] = useState('');
  const [includeProfile, setIncludeProfile] = useState(false);
  const submitting = useRef(false);
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [message, setMessage] = useState<string | null>(null);

  if (status === 'sent') {
    return (
      <p
        id="page-action-email-page"
        tabIndex={-1}
        className="text-ok mt-4 text-sm font-medium"
        role="status"
      >
        Sent to {email}. It has a link back here whenever you want it.
      </p>
    );
  }

  if (!open) {
    return (
      <button
        id="page-action-email-page"
        type="button"
        onClick={() => setOpen(true)}
        className={styles.emailLink}
      >
        <Mail className="h-4 w-4" aria-hidden="true" />
        Not ready? Email me this page
      </button>
    );
  }

  async function send() {
    if (submitting.current) return;
    const raw = includeProfile ? linkedin.trim() : '';
    const profile = raw
      ? linkedinProfileHref(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw)
      : null;
    if (raw && !profile) {
      setMessage('Use a personal profile link like linkedin.com/in/your-name or remove the link.');
      return;
    }
    submitting.current = true;
    setStatus('sending');
    setMessage(null);
    try {
      await apiSend(`/api/landing/${code}/email`, 'POST', {
        email,
        ...(profile ? { linkedin: profile } : {}),
      });
      setStatus('sent');
    } catch (error) {
      const reason = error instanceof ApiError ? error.message : '';
      setMessage(
        reason === 'invalid_email'
          ? 'That does not look like an email address.'
          : reason === 'rate_limited'
            ? 'That has been sent a few times already. Try again tomorrow.'
            : 'We couldn’t confirm delivery. Check your inbox before trying again.',
      );
      setStatus('error');
    } finally {
      submitting.current = false;
    }
  }

  return (
    <form
      id="page-action-email-page"
      tabIndex={-1}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="mt-4 flex flex-col gap-2"
    >
      <label htmlFor="email-me" className="text-ink-2 text-sm font-medium">
        Your email
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="email-me"
          type="email"
          required
          disabled={status === 'sending'}
          maxLength={254}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="border-line bg-surface text-ink focus:border-accent focus:ring-accent/20 h-11 min-w-0 flex-auto basis-32 rounded-[6px] border px-3 text-base focus:ring-2 focus:outline-none"
        />
        <button
          type="submit"
          disabled={status === 'sending'}
          className="bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent-hover text-on-accent h-11 shrink-0 rounded-[6px] px-4 text-[15px] font-medium disabled:opacity-50"
        >
          {status === 'sending' ? 'Sending…' : 'Send'}
        </button>
      </div>
      <button
        type="button"
        className="text-ink-2 min-h-11 self-start text-left text-sm underline underline-offset-4"
        aria-expanded={includeProfile}
        disabled={status === 'sending'}
        onClick={() => {
          setIncludeProfile(!includeProfile);
          setMessage(null);
        }}
      >
        {includeProfile ? 'Skip LinkedIn' : 'Add a LinkedIn profile (optional)'}
      </button>
      {includeProfile ? (
        <div className="flex min-w-0 flex-col gap-2">
          <label htmlFor="email-me-li" className="text-ink-2 mt-1 text-sm font-medium">
            Your LinkedIn <span className="text-ink-3 font-normal">(optional)</span>
          </label>
          <input
            id="email-me-li"
            type="text"
            disabled={status === 'sending'}
            maxLength={300}
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
            autoComplete="off"
            placeholder="linkedin.com/in/…"
            value={linkedin}
            onChange={(e) => setLinkedin(e.target.value)}
            className="border-line bg-surface text-ink focus:border-accent focus:ring-accent/20 h-11 rounded-[6px] border px-3 text-base focus:ring-2 focus:outline-none"
          />
        </div>
      ) : null}
      <p className="text-ink-3 text-[12px]">
        We&rsquo;ll send you this page. {repFirstName} can see your email
        {includeProfile ? ' and any profile link you add' : ''} too.
      </p>
      {message ? (
        <p className="text-crit text-[13px]" role="alert">
          {message}
        </p>
      ) : null}
    </form>
  );
}
