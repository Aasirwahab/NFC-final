import { requireStaff } from '@/lib/auth/staff';
import { serviceClient } from '@/lib/db/service';
import { listAccessRequests, type AccessRow } from '@/lib/ops/access';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { approveAccessAction, inviteAccessAction, revokeAccessAction } from './actions';

export const metadata = { title: 'Access · Operator console' };

const MESSAGES: Record<string, { text: string; bad?: boolean }> = {
  approved: { text: 'Approved. They can now sign up or sign in.' },
  revoked: { text: 'Approval removed.' },
  invited: { text: 'Invited. They can now sign up with that email.' },
  invited_no_email: {
    text: 'Invited, but the email was NOT sent (email is not set up or failed). Tell them yourself: they can sign up with that email.',
    bad: true,
  },
  invalid: { text: 'Check the name and email and try again.', bad: true },
  not_found: { text: 'That request no longer exists.', bad: true },
  failed: { text: 'Could not save. Try again.', bad: true },
};

const day = (iso: string) => iso.slice(0, 10);

export default async function AccessPage({ searchParams }: PageProps<'/ops/access'>) {
  await requireStaff();
  const { done, error } = await searchParams;
  const rows = await listAccessRequests(serviceClient());
  const pending = rows.filter((r) => !r.approved_at).length;
  const note = MESSAGES[typeof error === 'string' ? error : typeof done === 'string' ? done : ''];

  return (
    <div>
      <h1 className="font-display text-ink text-2xl font-bold tracking-tight">Access</h1>
      <p className="text-ink-3 mt-1 text-[13px]">
        Early access is invitation-only. {pending} waiting, {rows.length - pending} approved.
      </p>

      {note ? (
        <p
          className={`${note.bad ? 'text-crit' : 'text-ok'} mt-3 text-[13px]`}
          role={note.bad ? 'alert' : 'status'}
        >
          {note.text}
        </p>
      ) : null}

      <section className="border-line bg-surface shadow-card mt-4 rounded-xl border px-4 py-3.5">
        <h2 className="text-ink text-[15px] font-semibold">Invite by email</h2>
        <form action={inviteAccessAction} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input name="name" placeholder="Name" required maxLength={120} aria-label="Name" />
          <Input
            name="email"
            type="email"
            placeholder="Email"
            required
            maxLength={254}
            aria-label="Email"
          />
          <Button type="submit" size="md">
            Invite
          </Button>
        </form>
      </section>

      <ul className="mt-5 flex flex-col gap-2.5">
        {rows.map((row) => (
          <RequestRow key={row.id} row={row} />
        ))}
        {rows.length === 0 ? <li className="text-ink-3 text-[13px]">No requests yet.</li> : null}
      </ul>
    </div>
  );
}

function RequestRow({ row }: { row: AccessRow }) {
  const approved = Boolean(row.approved_at);
  return (
    <li className="border-line bg-surface shadow-card rounded-xl border px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-ink truncate text-[15px] font-semibold">{row.name}</p>
          <p className="text-ink-3 truncate text-[12px]">{row.email}</p>
        </div>
        <span
          className={`${approved ? 'bg-ok-bg text-ok' : 'bg-accent/10 text-accent'} shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium`}
        >
          {approved ? 'Approved' : 'Waiting'}
        </span>
      </div>
      <p className="text-ink-2 mt-2 text-[12px]">{row.role ?? 'No role given'}</p>
      <p className="text-ink-3 mt-1 font-mono text-[12px]">
        {row.ref ?? 'no ref'} · requested {day(row.created_at)}
        {approved ? ` · approved ${day(row.approved_at!)} by ${row.approved_by ?? 'unknown'}` : ''}
      </p>
      <form action={approved ? revokeAccessAction : approveAccessAction} className="mt-3">
        <input type="hidden" name="id" value={row.id} />
        <Button type="submit" size="sm" variant={approved ? 'secondary' : 'primary'}>
          {approved ? 'Revoke approval' : 'Approve'}
        </Button>
      </form>
    </li>
  );
}
