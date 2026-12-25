'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import styles from '@/app/ui-slice.module.css';
import type { SharedDetails } from '@/lib/db/card-leads';
import { apiSend } from '@/lib/http/client';

/**
 * "Shared details": what visitors left on the portfolio of the rep's cards (T-030).
 * Calm and phone-first: one row per person, tap an address to reply, delete when done.
 */
export function SharedDetailsList({
  initial,
  className = styles.sharedLeads,
}: {
  initial: SharedDetails[];
  className?: string;
}) {
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState('');
  const router = useRouter();

  async function remove(row: SharedDetails) {
    if (!window.confirm(`Delete ${row.name}'s details? This cannot be undone.`)) return;
    setError('');
    try {
      await apiSend(`/api/card-leads/${encodeURIComponent(row.id)}`, 'DELETE');
      setRows((current) => current.filter((r) => r.id !== row.id));
      router.refresh();
    } catch {
      setError('Could not delete just now. Please try again.');
    }
  }

  if (rows.length === 0) return null;
  return (
    <section id="shared-details" className={className} aria-label="Shared details">
      <h2 className="text-ink text-base font-semibold">Shared details · {rows.length}</h2>
      <p className="text-ink-3 mt-1 text-[13px] leading-snug">
        Left by people who opened one of your cards. Only you see these.
      </p>
      {error ? (
        <p className="text-crit mt-2 text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="mt-2.5">
        {rows.map((row) => (
          <li key={row.id} className={styles.sharedLead}>
            <p className="text-ink text-[15px] font-semibold">
              <bdi>{row.name}</bdi>
              {row.company ? (
                <span className="text-ink-2 font-normal">
                  {' '}
                  · <bdi>{row.company}</bdi>
                </span>
              ) : null}
            </p>
            <p className="mt-1 text-sm">
              <a className="text-accent underline" href={`mailto:${row.email}`}>
                {row.email}
              </a>
              {row.phone ? (
                <>
                  {' · '}
                  <a className="text-accent underline" href={`tel:${row.phone}`}>
                    {row.phone}
                  </a>
                </>
              ) : null}
            </p>
            {row.note ? (
              <p className="text-ink-2 mt-1 text-sm whitespace-pre-line">{row.note}</p>
            ) : null}
            <p className="text-ink-3 mt-1 text-[12px]">
              {row.cardCode ? `Card ${row.cardCode} · ` : ''}
              {new Date(row.createdAt).toLocaleDateString('en-GB', {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
              {row.cardUnverified ? ' · card not yet checked' : ''}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="md"
              className="mt-2"
              onClick={() => void remove(row)}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
