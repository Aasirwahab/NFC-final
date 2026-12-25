import { notFound } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { requireStaff } from '@/lib/auth/staff';
import { readMany } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { createTeamAction, switchTeamAction } from './actions';

export const metadata = { title: 'Teams · Operator console' };

const MESSAGES: Record<string, { text: string; bad?: boolean }> = {
  created: { text: 'Created, and off. Turn it on when they are ready.' },
  invalid: { text: 'Check the name and email and try again.', bad: true },
  user_not_found: { text: 'No confirmed account has that email.', bad: true },
  already_in_team: { text: 'That person is already on a team.', bad: true },
  failed: { text: 'Could not save. Try again.', bad: true },
};

export default async function OpsTeamPage({ searchParams }: PageProps<'/ops/team'>) {
  await requireStaff();
  if (!env.TEAMS_ENABLED) notFound();
  const { result } = await searchParams;
  const note = typeof result === 'string' && Object.hasOwn(MESSAGES, result) && MESSAGES[result];
  const teams = readMany(
    'ops teams read',
    await serviceClient()
      .from('teams')
      .select('id, name, enabled, team_members(left_at)')
      .order('name'),
  );

  return (
    <div>
      <h1 className="font-display text-ink text-2xl font-bold tracking-tight">Teams</h1>
      {note ? (
        <p
          className={`${note.bad ? 'text-crit' : 'text-ok'} mt-3 text-[13px]`}
          role={note.bad ? 'alert' : 'status'}
        >
          {note.text}
        </p>
      ) : null}
      <section className="border-line bg-surface shadow-card mt-4 rounded-xl border px-4 py-3.5">
        <h2 className="text-ink text-[15px] font-semibold">New team</h2>
        <form action={createTeamAction} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input name="name" placeholder="Team name" required maxLength={120} aria-label="Team" />
          <Input
            name="email"
            type="email"
            placeholder="First manager's email"
            required
            maxLength={254}
            aria-label="First manager's email"
          />
          <Button type="submit">Create</Button>
        </form>
      </section>
      <ul className="mt-5 flex flex-col gap-2.5">
        {teams.map((team) => (
          <li
            key={team.id}
            className="border-line bg-surface flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
          >
            <p className="text-ink min-w-0 text-[15px] font-semibold break-words">
              <bdi>{team.name}</bdi>
              <span className="text-ink-3 block text-[12px] font-normal">
                {team.enabled ? 'On' : 'Off'} ·{' '}
                {team.team_members.filter((member) => !member.left_at).length} members
              </span>
            </p>
            <form action={switchTeamAction}>
              <input type="hidden" name="id" value={team.id} />
              <input type="hidden" name="on" value={String(!team.enabled)} />
              <Button type="submit" variant={team.enabled ? 'secondary' : 'primary'}>
                Turn {team.enabled ? 'off' : 'on'}
              </Button>
            </form>
          </li>
        ))}
        {teams.length === 0 ? <li className="text-ink-3 text-[13px]">No teams yet.</li> : null}
      </ul>
    </div>
  );
}
