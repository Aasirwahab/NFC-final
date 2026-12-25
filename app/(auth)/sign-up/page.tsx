import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import { invitePath } from '@/lib/auth/safe-next';
import { env } from '@/lib/env';
import { SignUpFlow } from './sign-up-flow';

export const metadata = { title: 'Create an account' };

export default async function SignUpPage({ searchParams }: PageProps<'/sign-up'>) {
  const { next: asked } = await searchParams;
  const next = env.TEAMS_ENABLED ? invitePath(asked) : undefined;
  return (
    <TrustCard title="Create an account">
      <SignUpFlow next={next} />

      <p className="text-ink-2 text-center text-sm">
        Already have one?{' '}
        <Link
          href={next ? `/sign-in?next=${next}` : '/sign-in'}
          className="text-accent font-medium underline underline-offset-2"
        >
          Sign in
        </Link>
      </p>
    </TrustCard>
  );
}
