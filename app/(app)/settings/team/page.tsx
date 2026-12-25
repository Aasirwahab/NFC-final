import { notFound } from 'next/navigation';
import { ConfirmButton } from '@/components/confirm-button';
import { Button } from '@/components/ui/button';
import { requireRep } from '@/lib/db/server';
import { getTeam, listTeamEvents } from '@/lib/db/team';
import { memberName } from '@/lib/domain/team-report';
import { env } from '@/lib/env';
import { PageSlide } from '../../page-slide';
import { ScreenHeader } from '../../screen-header';
import styles from '../../signal.module.css';
import { SettingsRow } from '../settings-row';
import { cancelInviteAction, removeMemberAction } from './actions';
import { InviteForm } from './invite-form';

export const metadata = { title: 'Team' };
export const dynamic = 'force-dynamic';

const ERRORS: Record<string, string> = {
  last_manager: 'A team needs a manager. Invite another one first.',
  failed: "Couldn't do that. Try again.",
};

export default async function TeamPage({ searchParams }: PageProps<'/settings/team'>) {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const team = await getTeam(rep.userId);
  if (!team) notFound();
  const { error } = await searchParams;
  const message = typeof error === 'string' && Object.hasOwn(ERRORS, error) ? ERRORS[error] : null;
  const manager = team.role === 'manager';
  const [latest] = manager ? await listTeamEvents(rep.userId) : [];
  const members = team.members
    .map((member) => ({ ...member, name: memberName(member.name) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return (
    <PageSlide>
      <div className={styles.settingsScreen}>
        <ScreenHeader
          back={{ href: '/settings', label: 'Settings' }}
          title="Team"
          meta={<bdi className="break-words">{team.name}</bdi>}
        />
        {message ? (
          <p role="alert" className="text-crit px-1 pb-2 text-sm">
            {message}
          </p>
        ) : null}
        {latest ? (
          <div className={styles.settingsCard}>
            <SettingsRow
              href={`/events/team/${latest.id}`}
              title="Event report"
              subtitle={latest.name}
            />
          </div>
        ) : null}

        <h2 className={styles.label}>Members</h2>
        <ul className={styles.settingsCard}>
          {members.map((member) => (
            <li key={member.id} className={styles.settingsRow}>
              <span>
                <bdi>{member.name}</bdi>
                {member.id === rep.userId ? ' (you)' : ''}
                <small>{member.role === 'manager' ? 'Manager' : 'Rep'}</small>
              </span>
              {manager && member.id !== rep.userId ? (
                <form action={removeMemberAction}>
                  <input type="hidden" name="id" value={member.id} />
                  <ConfirmButton
                    message={`Remove ${member.name}? They lose access now and their unsent automatic messages to the team's people stop. The team keeps its numbers.`}
                  >
                    Remove<span className="sr-only"> {member.name}</span>
                  </ConfirmButton>
                </form>
              ) : null}
            </li>
          ))}
        </ul>

        {manager ? (
          <>
            {team.invites.length ? (
              <>
                <h2 className={styles.label}>Invited</h2>
                <ul className={styles.settingsCard}>
                  {team.invites.map((invite) => (
                    <li key={invite.id} className={styles.settingsRow}>
                      <span>
                        <bdi className="break-all">{invite.email}</bdi>
                        <small>{invite.role === 'manager' ? 'Manager' : 'Rep'}</small>
                      </span>
                      <form action={cancelInviteAction}>
                        <input type="hidden" name="id" value={invite.id} />
                        <Button type="submit" variant="ghost">
                          Cancel<span className="sr-only"> invite to {invite.email}</span>
                        </Button>
                      </form>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <h2 className={styles.label}>Invite</h2>
            <InviteForm />
          </>
        ) : null}

        <form action={removeMemberAction} className="mt-4 flex justify-center">
          <input type="hidden" name="id" value={rep.userId} />
          <ConfirmButton message="Leave this team? Your unsent automatic messages to people you shared with it stop. The team keeps its numbers.">
            Leave team
          </ConfirmButton>
        </form>
      </div>
    </PageSlide>
  );
}
