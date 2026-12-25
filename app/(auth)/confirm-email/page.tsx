import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import { resendSignUpCodeAction, verifySignUpCodeAction } from '../actions';
import { EmailCodeFlow } from '../code-step';

export const metadata = { title: 'Confirm your email' };

/** For a rep who created an account but closed the page before entering the code. */
export default function ConfirmEmailPage() {
  return (
    <TrustCard
      title="Confirm your email"
      description="We’ll send a code to the email you signed up with."
    >
      <EmailCodeFlow
        sendAction={resendSignUpCodeAction}
        verifyAction={verifySignUpCodeAction}
        sendLabel="Send the code"
      />

      <p className="text-ink-2 text-center text-sm">
        <Link
          href="/sign-in"
          className="text-accent inline-flex min-h-11 items-center font-medium underline underline-offset-2"
        >
          Back to sign in
        </Link>
      </p>
    </TrustCard>
  );
}
