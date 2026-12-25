'use client';

import { useActionState } from 'react';
import { CopyField } from '@/components/copy-field';
import { Field, Input } from '@/components/ui/field';
import styles from '../../signal.module.css';
import { sendInvite, type InviteState } from './actions';

export function InviteForm() {
  const [state, action, pending] = useActionState(sendInvite, {} as InviteState);
  return (
    <form action={action} className={`${styles.settingsFormCard} grid gap-3`}>
      <Field label="Work email" htmlFor="invite-email" error={state.error}>
        <Input
          key={state.email ?? state.sentTo}
          id="invite-email"
          name="email"
          type="email"
          autoComplete="off"
          autoCapitalize="none"
          defaultValue={state.email}
          required
        />
      </Field>
      <div className={styles.selectField}>
        <label htmlFor="invite-role" className={styles.label}>
          Role
        </label>
        <select id="invite-role" name="role" defaultValue="rep" className="text-base">
          <option value="rep">Rep</option>
          <option value="manager">Manager</option>
        </select>
      </div>
      <button type="submit" className={styles.primary} disabled={pending}>
        {pending ? 'Sending…' : 'Send invite'}
      </button>
      {state.sentTo ? (
        <div role="status" className="text-ink-2 text-sm">
          {state.link ? (
            <>
              No email went out. Send this link to <bdi className="break-all">{state.sentTo}</bdi>{' '}
              yourself.
              <CopyField value={state.link} label="Invite link" />
            </>
          ) : (
            <>
              Invite sent to <bdi className="break-all">{state.sentTo}</bdi>.
            </>
          )}
        </div>
      ) : null}
    </form>
  );
}
