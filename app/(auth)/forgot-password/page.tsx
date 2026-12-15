import Link from 'next/link';
import { requestPasswordResetAction, verifyResetCodeAction } from '../actions';
import { EmailCodeFlow } from '../code-step';

export const metadata = { title: 'Reset your password' };

export default function ForgotPasswordPage() {
  return (
    <div className="border-line bg-surface shadow-card rounded-xl border p-6">
      <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
        Reset your password
      </h1>
      <p className="text-ink-2 mb-6 text-sm">
        Enter your email and we will send a code to choose a new password.
      </p>

      <EmailCodeFlow
        sendAction={requestPasswordResetAction}
        verifyAction={verifyResetCodeAction}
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
