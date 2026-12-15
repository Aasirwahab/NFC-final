import Link from 'next/link';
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
      <div className="border-line bg-surface shadow-card rounded-xl border p-6">
        <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
          This link has expired
        </h1>
        <p className="text-ink-2 mb-4 text-sm">
          Links to reset a password work once, for a short time.
        </p>
        <Link
          href="/forgot-password"
          className="text-accent inline-flex min-h-11 items-center font-medium underline underline-offset-2"
        >
          Send a new link
        </Link>
      </div>
    );
  }

  return (
    <div className="border-line bg-surface shadow-card rounded-xl border p-6">
      <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
        Choose a new password
      </h1>
      <p className="text-ink-2 mb-6 text-sm">At least 10 characters.</p>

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
    </div>
  );
}
