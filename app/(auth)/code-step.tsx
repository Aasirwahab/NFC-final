'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import styles from '@/app/trust.module.css';
import { Field, Input } from '@/components/ui/field';
import type { AuthFormState } from '@/lib/schemas/auth';

export type AuthAction = (previous: AuthFormState, formData: FormData) => Promise<AuthFormState>;

export function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="block" className={styles.primary} disabled={pending}>
      {pending ? 'One moment…' : label}
    </Button>
  );
}

export function Message({ state }: { state: AuthFormState }) {
  if (state.error) {
    return (
      <p className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium" role="alert">
        {state.error}
      </p>
    );
  }
  if (state.notice) {
    return (
      <p className="bg-ok-bg text-ok rounded-lg px-3 py-2.5 text-sm font-medium" role="status">
        {state.notice}
      </p>
    );
  }
  return null;
}

const linkButton = 'text-accent min-h-11 w-full text-sm font-medium underline underline-offset-2';

function ResendButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={linkButton}>
      {pending ? 'Sending…' : 'Send a new code'}
    </button>
  );
}

/**
 * Takes the code from an email. The address travels in the form, never in the URL.
 * Codes, unlike links, cannot be spent by a mail scanner and work on any device.
 */
export function CodeStep({
  email,
  next,
  sent,
  verifyAction,
  resendAction,
  onRestart,
}: {
  email: string;
  /** Where to go once the code is right; the action checks it. */
  next?: string;
  sent: AuthFormState;
  verifyAction: AuthAction;
  resendAction: AuthAction;
  onRestart: () => void;
}) {
  const [checked, checkAction] = useActionState(verifyAction, {});
  const [resent, sendAgain] = useActionState(resendAction, {});
  // Whichever answer came last is the one to show.
  const [latest, setLatest] = useState<'check' | 'resend'>('check');
  const shown =
    latest === 'resend' && (resent.error || resent.notice)
      ? resent
      : checked.error
        ? checked
        : sent;

  return (
    <div className="flex flex-col gap-4">
      <form
        action={checkAction}
        onSubmit={() => setLatest('check')}
        className="flex flex-col gap-4"
      >
        <input type="hidden" name="email" value={email} />
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <Message state={shown} />
        <Field label="Code from the email" htmlFor="code" hint={`Sent to ${email}`}>
          <Input
            id="code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]*"
            maxLength={12}
            required
          />
        </Field>
        <Submit label="Continue" />
      </form>

      <form action={sendAgain} onSubmit={() => setLatest('resend')}>
        <input type="hidden" name="email" value={email} />
        <ResendButton />
      </form>
      <button type="button" onClick={onRestart} className={linkButton}>
        Use a different email
      </button>
    </div>
  );
}

/** Step one asks for the email and sends a code; step two takes the code. */
export function EmailCodeFlow({
  sendAction,
  verifyAction,
  sendLabel,
}: {
  sendAction: AuthAction;
  verifyAction: AuthAction;
  sendLabel: string;
}) {
  // "Use a different email" starts the steps afresh.
  const [attempt, setAttempt] = useState(0);
  return (
    <EmailCodeSteps
      key={attempt}
      sendAction={sendAction}
      verifyAction={verifyAction}
      sendLabel={sendLabel}
      onRestart={() => setAttempt((n) => n + 1)}
    />
  );
}

function EmailCodeSteps({
  sendAction,
  verifyAction,
  sendLabel,
  onRestart,
}: {
  sendAction: AuthAction;
  verifyAction: AuthAction;
  sendLabel: string;
  onRestart: () => void;
}) {
  const [sent, send] = useActionState(sendAction, {});

  if (sent.sentTo) {
    return (
      <CodeStep
        email={sent.sentTo}
        sent={sent}
        verifyAction={verifyAction}
        resendAction={sendAction}
        onRestart={onRestart}
      />
    );
  }

  return (
    <form action={send} className="flex flex-col gap-4">
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      {sent.error ? <Message state={sent} /> : null}
      <Submit label={sendLabel} />
    </form>
  );
}
