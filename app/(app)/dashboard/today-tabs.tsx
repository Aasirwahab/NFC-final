'use client';

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { defaultTodayTab } from '@/lib/rep/today';
import styles from '../signal.module.css';

/** Active | Not opened. Plain client state; both panels are rendered on the server. */
export function TodayTabs({
  activeCount,
  unopenedCount,
  active,
  activeNeeds,
  unopenedNeeds,
  shared,
  unopened,
}: {
  activeCount: number;
  unopenedCount: number;
  active: ReactNode;
  activeNeeds: ReactNode;
  unopenedNeeds: ReactNode;
  shared: ReactNode;
  unopened: ReactNode;
}) {
  const [tab, setTab] = useState<'active' | 'unopened'>(() =>
    defaultTodayTab(activeCount, unopenedCount),
  );
  const base = useId();
  const items = [
    { key: 'active', label: `Active (${activeCount})` },
    { key: 'unopened', label: `Not opened (${unopenedCount})` },
  ] as const;

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : tab === 'active' ? 1 : 0;
    setTab(items[next]!.key);
    document.getElementById(`${base}-${items[next]!.key}`)?.focus();
  }

  return (
    <>
      <div role="tablist" aria-label="Leads" className={styles.todayTabs} data-selected={tab}>
        {items.map(({ key, label }) => (
          <button
            key={key}
            id={`${base}-${key}`}
            type="button"
            role="tab"
            aria-selected={tab === key}
            aria-controls={`${base}-panel`}
            tabIndex={tab === key ? 0 : -1}
            className={styles.todayTab}
            onClick={() => setTab(key)}
            onKeyDown={onKeyDown}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-${tab}`}
        className={styles.todayPanel}
      >
        {tab === 'active' ? activeNeeds : unopenedNeeds}
        {shared}
        {tab === 'active' ? active : unopened}
      </div>
    </>
  );
}
