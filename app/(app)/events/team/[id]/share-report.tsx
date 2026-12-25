'use client';

import { useState, useTransition } from 'react';
import { CopyField } from '@/components/copy-field';
import { Button } from '@/components/ui/button';
import styles from '../../../signal.module.css';
import { TopicCounts } from '@/components/report-numbers';
import type { Topic } from '@/lib/domain/team-report';
import { createLink, turnOffLinks, type LinkState } from './actions';

/** The link can be read once, here: only its hash is stored. */
export function ShareReport({ id, live, topics }: { id: string; live: number; topics: Topic[] }) {
  // Off for every new link. The list behind it is the one the reader gets, and its names are what is sent.
  const [include, setInclude] = useState(false);
  const [state, setState] = useState<LinkState>({});
  const [pending, start] = useTransition();
  const run = (work: (id: string) => Promise<LinkState>) =>
    start(async () => {
      try {
        const next = await work(id);
        setState((before) => (next.error ? { ...before, error: next.error } : next));
      } catch {
        setState((before) => ({ ...before, error: 'No signal. Try again.' }));
      }
    });

  return (
    <section className="grid gap-2" aria-label="Share report">
      {state.url ? (
        <div role="status" className="text-ink-2 text-sm">
          Anyone with this link sees results{include ? ' and topics' : ''}. Works until{' '}
          {state.until}.
          <CopyField value={state.url} label="Report link" />
        </div>
      ) : (
        <>
          {topics.length ? (
            <details className={styles.folded}>
              <summary>
                Topics on the shared page
                <strong className="flex-1 text-end">{include ? 'On' : 'Off'}</strong>
              </summary>
              <div className={styles.foldedBody}>
                <p>The reader would see exactly this. Check it names nobody.</p>
                <TopicCounts topics={topics} rowClassName={styles.workRow} />
                <label className="flex min-h-11 items-center justify-between gap-3">
                  Include topics
                  <input
                    type="checkbox"
                    className="accent-accent size-6 shrink-0"
                    checked={include}
                    disabled={pending}
                    onChange={(event) => setInclude(event.target.checked)}
                  />
                </label>
              </div>
            </details>
          ) : null}
          <button
            type="button"
            className={styles.primary}
            disabled={pending}
            onClick={() =>
              run((event) => createLink(event, include ? topics.map(({ name }) => name) : []))
            }
          >
            {pending ? 'One moment…' : 'Share report'}
          </button>
        </>
      )}
      {state.error ? (
        <p role="alert" className="text-crit text-sm">
          {state.error}
        </p>
      ) : null}
      {live > 0 || state.url ? (
        <Button type="button" variant="ghost" disabled={pending} onClick={() => run(turnOffLinks)}>
          {live > 1 ? `Turn off ${live} shared links` : 'Turn off shared link'}
        </Button>
      ) : null}
    </section>
  );
}
