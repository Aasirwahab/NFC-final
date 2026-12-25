'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiSend, ApiError } from '@/lib/http/client';
import {
  needsSummaryMaxLength,
  type NeedsSummaryLine,
  type NeedsSummaryView,
} from '@/lib/rep/needs-summary-view';
import s from './session.module.css';

export function NeedsSummary({
  summary,
  sessionId,
  revision,
  onTopics,
}: {
  summary: NeedsSummaryView;
  sessionId: string;
  revision: number;
  onTopics: () => void;
}) {
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [editing, setEditing] = useState<{
    id: NeedsSummaryLine;
    revision: number;
    version: string | null;
  } | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const editingId = editing?.id;
  useEffect(() => {
    if (editingId) input.current?.focus();
  }, [editingId]);
  const locked = saving || refreshing;
  const changed = editing && (editing.revision !== revision || editing.version !== summary.version);

  function close() {
    setEditing(null);
    setError('');
    requestAnimationFrame(() => document.getElementById(`edit-needs-${editingId}`)?.focus());
  }

  async function save(text: string | null) {
    if (!editing || locked || changed) return;
    setSaving(true);
    setError('');
    try {
      await apiSend(`/api/sessions/${sessionId}/needs-summary`, 'POST', {
        line: editing.id,
        revision: editing.revision,
        version: editing.version,
        text,
      });
      close();
      refresh(() => router.refresh());
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setError('Changed on another device. Reopen to edit.');
        refresh(() => router.refresh());
      } else {
        setError('Could not save. Try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section id="plan" aria-labelledby="needs-summary-title" className={s.panel}>
      <h2 id="needs-summary-title" className="font-semibold">
        What they need
      </h2>
      {summary.lines.length === 0 && (
        <a
          href="#quick-note"
          onClick={(event) => {
            event.preventDefault();
            onTopics();
          }}
          className="text-ink-2 inline-flex items-center self-start text-sm underline"
        >
          Add what you talked about
        </a>
      )}
      {summary.lines.map((line) => (
        <div key={line.id} className="min-w-0">
          {editing?.id === line.id ? (
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void save(draft.trim());
              }}
            >
              <label className="grid gap-1">
                <span className="text-sm font-medium">{line.label}</span>
                <input
                  ref={input}
                  dir="auto"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={needsSummaryMaxLength}
                  disabled={saving}
                />
              </label>
              <div className="flex flex-wrap gap-1">
                <Button type="submit" disabled={locked || Boolean(changed) || !draft.trim()}>
                  Save
                </Button>
                {line.own && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={locked || Boolean(changed)}
                    onClick={() => void save(null)}
                  >
                    Clear
                  </Button>
                )}
                <Button type="button" variant="ghost" disabled={saving} onClick={close}>
                  Cancel
                </Button>
              </div>
              {(error || changed) && (
                <p className="text-ink-2 text-xs" role="status">
                  {error || 'Changed on another device. Reopen to edit.'}
                </p>
              )}
            </form>
          ) : (
            <button
              id={`edit-needs-${line.id}`}
              type="button"
              className="block w-full rounded-md pb-1 text-start"
              disabled={locked}
              onClick={() => {
                setDraft(line.text.slice(0, needsSummaryMaxLength));
                setError('');
                setEditing({ id: line.id, revision, version: summary.version });
              }}
            >
              <span className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-medium">{line.label}</span>
                {line.guess && <span className="text-ink-2 text-xs">Guess</span>}
                <span className="text-ink-2 text-xs">{line.source}</span>
                <Pencil size={12} className="text-ink-2 ms-auto shrink-0" aria-hidden="true" />
              </span>
              <span dir="auto" className="line-clamp-2 wrap-anywhere">
                {line.text}
              </span>
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
