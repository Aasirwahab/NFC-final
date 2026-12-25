'use client';

import { useState, useTransition } from 'react';
import styles from '../../signal.module.css';
import { setBookingAlertAction } from '../actions';

export function BookingAlertSwitch({ enabled }: { enabled: boolean }) {
  const [checked, setChecked] = useState(enabled);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  return (
    <>
      <label className={styles.settingsRow}>
        <span>Tell me when someone opens booking</span>
        <input
          type="checkbox"
          role="switch"
          className="accent-accent h-5 w-5 shrink-0"
          checked={checked}
          disabled={pending}
          onChange={(event) => {
            const next = event.target.checked;
            setError(undefined);
            startTransition(async () => {
              try {
                const result = await setBookingAlertAction(next);
                if (result.saved) setChecked(next);
                setError(result.error);
              } catch {
                setError('Could not save your notification setting.');
              }
            });
          }}
        />
      </label>
      {error ? (
        <p className="text-ink-2 pb-2 text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
