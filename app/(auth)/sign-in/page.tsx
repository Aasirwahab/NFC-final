import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import { invitePath } from '@/lib/auth/safe-next';
import { env } from '@/lib/env';
import { signInAction } from '../actions';
import { AuthForm } from '../auth-form';

export const metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  const { next } = await searchParams;
  const invite = env.TEAMS_ENABLED ? invitePath(next) : undefined;

  return (
    <TrustCard title="Sign in">
      <AuthForm
        action={signInAction}
        submitLabel="Sign in"
        hiddenNext={typeof next === 'string' ? next : undefined}
        fields={[
          {
            name: 'email',
            label: 'Email',
            type: 'email',
            autoComplete: 'email',
            required: true,
          },
          {
            name: 'password',
            label: 'Password',
            type: 'password',
            autoComplete: 'current-password',
            required: true,
          },
        ]}
      />

      <p className="text-center text-sm">
        <Link
          href="/forgot-password"
          className="text-ink-2 inline-flex min-h-11 items-center font-medium underline underline-offset-2"
        >
          Forgot password?
        </Link>
      </p>

      <p className="text-ink-2 text-center text-sm">
        No account?{' '}
        <Link
          href={invite ? `/sign-up?next=${invite}` : '/sign-up'}
          className="text-accent font-medium underline underline-offset-2"
        >
          Create one
        </Link>
      </p>
    </TrustCard>
  );
}
