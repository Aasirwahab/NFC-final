import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import styles from '@/app/trust.module.css';
import { updatePasswordAction } from '../actions';
import { AuthForm } from '../auth-form';
import { createAuthClient } from '@/lib/db/server';

export const metadata = { title: 'Choose a new password' };
export const dynamic = 'force-dynamic';

export default async function UpdatePasswordPage() {
  const supabase = await createAuthClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return (
      <TrustCard title="Your reset has expired" description="Ask for a fresh code to try again.">
        <Link href="/forgot-password" className={styles.primary}>
          Send a new code
        </Link>
      </TrustCard>
    );
  }

  return (
    <TrustCard title="Choose a new password" description="Use at least 10 characters.">
      <AuthForm
        action={updatePasswordAction}
        submitLabel="Save password"
        fields={[
          {
            name: 'password',
            label: 'New password',
            type: 'password',
            autoComplete: 'new-password',
            required: true,
          },
          {
            name: 'confirm',
            label: 'Repeat the password',
            type: 'password',
            autoComplete: 'new-password',
            required: true,
          },
        ]}
      />
    </TrustCard>
  );
}
