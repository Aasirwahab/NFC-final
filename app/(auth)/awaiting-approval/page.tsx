import { redirect } from 'next/navigation';
import { repMayUseApp } from '@/lib/auth/approval';
import { APPROVAL_UNAVAILABLE_MESSAGE } from '@/lib/auth/access-copy';
import { getRep } from '@/lib/db/server';
import { SignOutButton } from '@/components/sign-out-button';
import { signOutAction } from '../actions';

export const metadata = { title: 'Awaiting approval' };
export const dynamic = 'force-dynamic';

/**
 * Where a signed-in person lands when they have not been approved yet. Not an
 * error: they are on the list, or about to be. Approved people who arrive here
 * (a bookmark, a stale tab) are sent on to the app.
 */
export default async function AwaitingApprovalPage() {
  const rep = await getRep();
  if (!rep) redirect('/sign-in');
  // Same question as requireRep, on the CONFIRMED email, or the two pages bounce.
  const approval = await repMayUseApp(rep.confirmedEmail ?? '');
  if (approval) redirect('/dashboard');

  return (
    <div className="border-line bg-surface shadow-card rounded-xl border p-6">
      <h1 className="font-display text-ink mb-1 text-2xl font-semibold tracking-tight">
        Awaiting approval
      </h1>
      <p className="text-ink-2 mb-4 text-sm">
        {approval === null ? (
          APPROVAL_UNAVAILABLE_MESSAGE
        ) : (
          <>
            INSIGNAR is invitation-only during early access. Your account is not approved yet. We
            will email you at <span className="text-ink font-medium">{rep.email}</span> when it is,
            then you can sign in again.
          </>
        )}
      </p>
      <SignOutButton action={signOutAction} />
    </div>
  );
}
