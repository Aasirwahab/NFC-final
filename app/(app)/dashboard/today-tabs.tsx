'use client';

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import styles from '../signal.module.css';

/** To do | Done. Plain client state; both panels are rendered on the server. */
export function TodayTabs({
  replies,
  hero,
  todoCount,
  doneCount,
  todo,
  done,
}: {
  replies: number;
  hero: ReactNode;
  todoCount: number;
  doneCount: number;
  todo: ReactNode;
  done: ReactNode;
}) {
  const [tab, setTab] = useState<'todo' | 'done'>('todo');
  const base = useId();
  function openReplies() {
    setTab('todo');
    requestAnimationFrame(() => {
      const firstReply = document
        .getElementById(`${base}-panel`)
        ?.querySelector<HTMLElement>('[data-reply]');
      (firstReply ?? document.getElementById(`${base}-todo`))?.focus();
    });
  }
  const items = [
    { key: 'todo', label: `To do (${todoCount})` },
    { key: 'done', label: `Done (${doneCount})` },
  ] as const;

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : tab === 'todo' ? 1 : 0;
    setTab(items[next]!.key);
    document.getElementById(`${base}-${items[next]!.key}`)?.focus();
  }

  return (
    <>
      {replies ? (
        <button type="button" className={styles.repliesWaiting} onClick={openReplies}>
          <strong>
            {replies} {replies === 1 ? 'reply' : 'replies'} waiting
          </strong>
          <span>Open</span>
        </button>
      ) : null}
      {hero}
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
        {tab === 'todo' ? todo : done}
      </div>
    </>
  );
}
