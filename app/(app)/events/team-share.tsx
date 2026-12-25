import { ConfirmButton } from '@/components/confirm-button';
import type { TeamEventState } from '@/lib/db/team';
import styles from '../signal.module.css';
import { shareEventAction } from './team/[id]/actions';

/** On a team member's own event: whether it counts for the team, and the one step that changes it. */
export function TeamShare({
  id,
  state,
  failed,
}: {
  id: string;
  state: TeamEventState;
  failed: boolean;
}) {
  const shared = Boolean(state.teamEventId);
  const earlier = `${state.private} ${state.private === 1 ? 'person is' : 'people are'} still private`;
  const sees = 'Managers see numbers and topics, never names or notes.';
  return (
    <div className={`${styles.workCard} px-3`}>
      <div className={styles.workRow}>
        <span>
          {shared ? (
            <>
              Shared with <bdi>{state.team}</bdi>
            </>
          ) : (
            'Only you see this event'
          )}
          {shared && state.private ? <small>{earlier}</small> : null}
          {failed ? (
            <small role="alert" className="text-crit">
              Couldn&rsquo;t share. Try again.
            </small>
          ) : null}
        </span>
        {!shared || state.private ? (
          <form action={shareEventAction}>
            <input type="hidden" name="id" value={id} />
            {shared ? <input type="hidden" name="earlier" value="true" /> : null}
            <ConfirmButton
              message={
                shared
                  ? `Count these people for ${state.team}? ${sees} This can't be undone.`
                  : `Share this event with ${state.team}? People you save here from now on count for the team. ${sees}`
              }
            >
              {shared ? 'Add them' : 'Share'}
            </ConfirmButton>
          </form>
        ) : null}
      </div>
    </div>
  );
}
