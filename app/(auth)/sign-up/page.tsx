import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import { SignUpFlow } from './sign-up-flow';

export const metadata = { title: 'Create an account' };

export default function SignUpPage() {
  return (
    <TrustCard title="Create an account">
      <SignUpFlow />

      <p className="text-ink-2 text-center text-sm">
        Already have one?{' '}
        <Link href="/sign-in" className="text-accent font-medium underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </TrustCard>
  );
}
