'use client';

import { useState } from 'react';
import { CONTACT_EMAIL } from '@/app/(marketing)/trust-details';
import styles from '@/app/trust.module.css';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';

const confirmation = 'DELETE';
const requestLink = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
  'INSIGNAR account deletion request',
)}&body=${encodeURIComponent('Please verify and process my INSIGNAR account deletion request.')}`;

export function DeletionRequest() {
  const [typed, setTyped] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  if (confirmed) {
    return (
      <div className="grid gap-3">
        <p className="text-ink-2 text-sm">
          Email {CONTACT_EMAIL} from your sign-in address so your account can be verified. Your
          account stays active until the request is processed.
        </p>
        <a href={requestLink} className={styles.primary} ref={(link) => link?.focus()}>
          Open email draft
        </a>
      </div>
    );
  }

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed === confirmation) setConfirmed(true);
      }}
    >
      <Field label={`Type ${confirmation} to continue`} htmlFor="deletion-confirmation">
        <Input
          id="deletion-confirmation"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          maxLength={confirmation.length}
          required
        />
      </Field>
      <Button
        type="submit"
        size="block"
        className={styles.primary}
        disabled={typed !== confirmation}
      >
        Prepare request
      </Button>
    </form>
  );
}
