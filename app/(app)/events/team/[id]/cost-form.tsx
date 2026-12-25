'use client';

import { useActionState } from 'react';
import { Field, Input } from '@/components/ui/field';
import { CURRENCIES } from '@/lib/domain/stand-cost';
import styles from '../../../signal.module.css';
import { saveCost, type CostState } from './actions';

export function CostForm({
  id,
  cost,
  currency,
}: {
  id: string;
  cost: number | null;
  currency: string;
}) {
  const [state, action, pending] = useActionState(saveCost.bind(null, id), {} as CostState);
  return (
    <form action={action} className="grid gap-3">
      <Field label="What the stand cost" htmlFor="stand-cost" error={state.error}>
        <div className="flex gap-2">
          <Input
            key={state.cost ?? cost ?? ''}
            id="stand-cost"
            name="cost"
            inputMode="decimal"
            autoComplete="off"
            maxLength={16}
            className="min-w-0 flex-1"
            defaultValue={state.cost ?? cost ?? ''}
          />
          <select
            key={state.currency ?? currency}
            name="currency"
            aria-label="Currency"
            defaultValue={state.currency ?? currency}
            className="border-field-line bg-surface text-ink h-12 rounded-lg border px-2 text-base"
          >
            {CURRENCIES.map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </div>
      </Field>
      <button type="submit" className={styles.captureEvent} disabled={pending}>
        {pending ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
}
