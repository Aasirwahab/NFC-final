'use client';
import { useState, type ReactNode } from 'react';
import { UserPlus } from 'lucide-react';
import { apiSend, ApiError } from '@/lib/http/client';
import { OFFER_CONSENT_VERSION, CALLBACK_CONSENT_VERSION } from '@/lib/landing/capture-view';
import css from './offer.module.css';

type Ask = { code: string; first: string; copy: string | null; preview: boolean };

export function emailReceipt(first: string, sent: boolean | undefined, recorded = false) {
  return sent === false
    ? recorded
      ? `${first} has your email and will send it.`
      : 'Please try again later.'
    : sent
      ? 'Check your inbox.'
      : `Your request went to ${first}.`;
}

export function EmailBox({ code, first, copy, preview, dismiss }: Ask & { dismiss?: () => void }) {
  const [state, setState] = useState<'ready' | 'busy' | 'done'>('ready');
  const [receipt, setReceipt] = useState('');
  const [error, setError] = useState('');
  const [typing, setTyping] = useState(false);
  if (state === 'done')
    return (
      <p className={css.card} role="status">
        {receipt}
      </p>
    );
  const button = copy ? (dismiss ? 'Send it' : 'Email me') : 'Contact me';
  const row = (
    <div className={css.row}>
      <input
        name="email"
        aria-label="Your email"
        placeholder="Your email"
        autoComplete="email"
        type="email"
        inputMode="email"
        required
        maxLength={254}
        disabled={preview}
        onChange={(e) => setTyping(!!e.target.value)}
      />
      <button disabled={preview || state === 'busy'} className={`${css.b} ${dismiss ? css.k : ''}`}>
        {state === 'busy' ? 'Please wait…' : button}
      </button>
    </div>
  );
  return (
    <section className={css.card} data-typing={typing || state === 'busy' ? true : undefined}>
      <h2>
        {copy ? `Keep the ${copy}${dismiss ? '?' : ''}` : `Want ${first} to get back to you?`}
      </h2>
      {preview ? (
        row
      ) : (
        <form
          method="post"
          onSubmit={async (e) => {
            e.preventDefault();
            if (state === 'busy') return;
            const email = new FormData(e.currentTarget).get('email');
            setState('busy');
            setError('');
            try {
              const response = await apiSend<{ sent?: boolean; recorded?: boolean }>(
                `/api/landing/${code}/email`,
                'POST',
                {
                  email,
                  consent: true,
                  consentVersion: copy ? OFFER_CONSENT_VERSION : CALLBACK_CONSENT_VERSION,
                },
              );
              setReceipt(emailReceipt(first, response.sent, response.recorded));
              setState('done');
            } catch (e) {
              setState('ready');
              setError(
                e instanceof ApiError && e.status === 429
                  ? 'Please try again later.'
                  : e instanceof ApiError && e.status === 400
                    ? 'Check your email address.'
                    : 'Couldn’t complete that. Reload and try again.',
              );
            }
          }}
        >
          {row}
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <p className={css.fine}>
        {copy ? `${first} sends it to you.` : `Only ${first} may email you about this.`} No mailing
        list.
      </p>
      {dismiss && (
        <button className={css.lnk} disabled={state === 'busy'} onClick={dismiss}>
          No thanks
        </button>
      )}
    </section>
  );
}

export function StandActions({
  ask,
  links,
  tile,
  initial = false,
  ...props
}: Ask & { ask: boolean; links: ReactNode; tile: ReactNode; initial?: boolean }) {
  const [phase, setPhase] = useState<'start' | 'ask' | 'closed'>(initial ? 'ask' : 'start');
  const asking = phase === 'ask' && ask;
  // Keep this anchor mounted. Safari must handle the vCard as the direct user gesture.
  function open() {
    if (phase !== 'start') return;
    const key = 'contact-opened:' + props.code;
    try {
      if (!props.preview && sessionStorage.getItem(key)) {
        setPhase('closed');
        return;
      }
      if (!props.preview) sessionStorage.setItem(key, '1');
    } catch {
      /* Storage may be unavailable in a private tab. */
    }
    setPhase(ask ? 'ask' : 'closed');
  }
  const label = (
    <>
      <UserPlus aria-hidden="true" />
      {phase === 'start' ? `Save ${props.first}’s contact` : 'Open contact again'}
    </>
  );
  const style = `${css.b} ${asking ? '' : css.k}`;
  return (
    <>
      {props.preview ? (
        <button className={style} onClick={open}>
          {label}
        </button>
      ) : (
        <a
          id="page-action-save-contact"
          className={style}
          href={`/c/${props.code}/contact`}
          onClick={open}
        >
          {label}
        </a>
      )}
      {asking ? (
        <>
          {tile}
          <EmailBox {...props} dismiss={() => setPhase('closed')} />
          {links}
        </>
      ) : (
        <>
          {links}
          {tile}
        </>
      )}
    </>
  );
}

export function ExampleLink({
  code,
  href,
  children,
  className,
}: {
  code?: string;
  href?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      className={className}
      aria-disabled={!href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={
        href && code
          ? () => void apiSend(`/api/landing/${code}/example-opened`, 'POST').catch(() => {})
          : undefined
      }
    >
      {children}
    </a>
  );
}

export function SocialLink({
  code,
  href,
  children,
  linkedin,
}: {
  code: string;
  href: string;
  children: ReactNode;
  linkedin: boolean;
}) {
  return (
    <a
      href={href}
      rel="noopener noreferrer"
      target={href.startsWith('tel:') ? undefined : '_blank'}
      className={css.b}
      id={linkedin ? 'page-action-linkedin' : undefined}
      onClick={() => {
        if (linkedin) void apiSend(`/api/landing/${code}/linkedin-opened`, 'POST').catch(() => {});
      }}
    >
      {children}
    </a>
  );
}
