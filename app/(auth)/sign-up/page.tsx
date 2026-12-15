import Link from 'next/link';
import { SignUpFlow } from './sign-up-flow';

export const metadata = { title: 'Create an account' };

export default function SignUpPage() {
  return (
    <div className="border-line bg-surface shadow-card rounded-xl border p-6">
      <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
        Create an account
      </h1>
      <p className="text-ink-2 mb-6 text-sm">Three quick steps, then tap your first card.</p>

      <SignUpFlow />

      <p className="text-ink-2 mt-6 text-center text-sm">
        Already have one?{' '}
        <Link href="/sign-in" className="text-accent font-medium underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </div>
  );
}
