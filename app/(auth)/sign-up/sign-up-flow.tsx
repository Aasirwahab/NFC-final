'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { Field, Input } from '@/components/ui/field';
import { PasswordInput } from '@/components/ui/password-input';
import { ACCESS_REQUEST_PATH } from '@/lib/auth/access-copy';
import { resendSignUpCodeAction, signUpAction, verifySignUpCodeAction } from '../actions';
import { CodeStep, Message, Submit } from '../code-step';

/** Create the account, then confirm the address with the emailed code. */
export function SignUpFlow({ next }: { next?: string }) {
  const [attempt, setAttempt] = useState(0);
  return <SignUpSteps key={attempt} next={next} onRestart={() => setAttempt((n) => n + 1)} />;
}

function SignUpSteps({ next, onRestart }: { next?: string; onRestart: () => void }) {
  const [state, action] = useActionState(signUpAction, {});

  if (state.sentTo) {
    return (
      <CodeStep
        email={state.sentTo}
        next={next}
        sent={state}
        verifyAction={verifySignUpCodeAction}
        resendAction={resendSignUpCodeAction}
        onRestart={onRestart}
      />
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4">
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field
        label="Your name"
        hint="Prospects see this on the page their card opens."
        htmlFor="fullName"
      >
        <Input id="fullName" name="fullName" type="text" autoComplete="name" required />
      </Field>
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label="Password" hint="At least 10 characters." htmlFor="password">
        <PasswordInput id="password" name="password" autoComplete="new-password" required />
      </Field>

      {state.error && state.requestAccess ? (
        <p className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium" role="alert">
          {state.error}{' '}
          <Link href={ACCESS_REQUEST_PATH} className="underline underline-offset-2">
            Request access
          </Link>
        </p>
      ) : (
        <Message state={state} />
      )}

      <Submit label="Create account" />
    </form>
  );
}
