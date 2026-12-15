import Link from 'next/link';
import { resendSignUpCodeAction, verifySignUpCodeAction } from '../actions';
import { EmailCodeFlow } from '../code-step';

export const metadata = { title: 'Confirm your email' };

/** For a rep who created an account but closed the page before entering the code. */
export default function ConfirmEmailPage() {
  return (
    <div className="border-line bg-surface shadow-card rounded-xl border p-6">
      <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
        Confirm your email
      </h1>
      <p className="text-ink-2 mb-6 text-sm">
        Enter the email you signed up with and we will send a code to confirm it.
      </p>

      <EmailCodeFlow
        sendAction={resendSignUpCodeAction}
        verifyAction={verifySignUpCodeAction}
        sendLabel="Send the code"
      />

      <p className="text-ink-2 mt-6 text-center text-sm">
        <Link
          href="/sign-in"
          className="text-accent inline-flex min-h-11 items-center font-medium underline underline-offset-2"
        >
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
