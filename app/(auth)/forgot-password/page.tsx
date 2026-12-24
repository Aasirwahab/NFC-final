import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import { requestPasswordResetAction, verifyResetCodeAction } from '../actions';
import { EmailCodeFlow } from '../code-step';

export const metadata = { title: 'Reset your password' };

export default function ForgotPasswordPage() {
  return (
    <TrustCard title="Reset your password" description="We’ll email you a reset code.">
      <EmailCodeFlow
        sendAction={requestPasswordResetAction}
        verifyAction={verifyResetCodeAction}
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
