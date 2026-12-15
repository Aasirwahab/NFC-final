'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/field';
import { ApiError, apiSend, dailyLimitMessage } from '@/lib/http/client';
import { cn } from '@/lib/cn';
import signal from '../../../signal.module.css';

/**
 * The rep's tools above the preview (spec §14.5): edit the pitch, go back to the
 * generated one, and rate what INSIGNAR wrote.
 *
 * Editing is optional and never asked for. The whole design assumes reps will not
 * review anything at an event; this is for the rep who looks and wants to fix one
 * line.
 */

type Rating = { rating: number; reason: string | null };
type Warning = { check: string; detail: string };

const BLOCKED_MESSAGES: Record<string, string> = {
  echoes_note:
    'That repeats something from your private note. It stays private — take it out and save again.',
  empty: 'The pitch cannot be empty.',
};

export function PitchTools({
  sessionId,
  shownPitch,
  edited,
  safeNoteLive,
  unapprovedSafeNoteRevision,
  canRate,
  rating: initialRating,
  draft = false,
}: {
  sessionId: string;
  shownPitch: string;
  edited: boolean;
  safeNoteLive: boolean;
  unapprovedSafeNoteRevision: number | null;
  canRate: boolean;
  rating: Rating | null;
  draft?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(shownPitch);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Warning[] | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await apiSend<{ warnings: Warning[] }>(
        `/api/sessions/${sessionId}/pitch`,
        'PUT',
        { text },
      );
      setWarnings(result.warnings);
      setEditing(false);
      router.refresh();
    } catch (caught) {
      const code = caught instanceof Error ? caught.message : '';
      setError(BLOCKED_MESSAGES[code] ?? 'Could not save the pitch. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function keepSafeNote() {
    if (unapprovedSafeNoteRevision === null) {
      router.push('/dashboard');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/pitch/approve`, 'POST', {
        approved: true,
        seenRevision: unapprovedSafeNoteRevision,
        seenStatus: 'failed',
      });
      router.push('/dashboard');
      router.refresh();
    } catch (caught) {
      if (caught instanceof ApiError && caught.message === 'pitch_changed') {
        setError('A newer version has been written. Read it before deciding.');
        router.refresh();
      } else {
        setError('Could not keep the standard note. Try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!confirm('Restore the original pitch INSIGNAR wrote? Your edit will be discarded.')) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/pitch`, 'DELETE');
      setWarnings(null);
      router.refresh();
    } catch {
      setError('Could not restore the original. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const editButtons = (
    <>
      <Button
        variant="secondary"
        className={`min-h-11 px-3 ${signal.buttonCaps}`}
        onClick={() => {
          // Start from what is on the page now, not from an earlier edit.
          setText(shownPitch);
          setEditing(true);
        }}
      >
        {safeNoteLive ? 'Edit and send' : 'Edit'}
      </Button>
    </>
  );

  return (
    <section className="mt-5 flex flex-col gap-3">
      {edited ? (
        <div className="bg-accent-soft text-ink-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm">
          <span>
            {draft
              ? 'You edited this draft. Rewriting keeps your version.'
              : 'You edited this pitch. It stays yours, even if the page is rewritten.'}
          </span>
          <button
            type="button"
            onClick={reset}
            disabled={busy}
            className="text-accent font-medium underline underline-offset-2"
          >
            Restore original
          </button>
        </div>
      ) : null}

      {editing ? (
        <div className="flex flex-col gap-2">
          <label htmlFor="pitch" className="text-ink-2 text-sm font-medium">
            The pitch
          </label>
          <p className="text-ink-3 -mt-1 text-[13px]">
            The greeting is added for you. Leave a blank line between paragraphs.
          </p>
          <Textarea
            id="pitch"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={10}
            className="text-base leading-relaxed"
          />
          <div className="flex gap-2">
            <Button onClick={save} disabled={busy || !text.trim()}>
              {busy ? 'Saving…' : safeNoteLive ? 'Send edited note' : 'Save pitch'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setEditing(false);
                setText(shownPitch);
                setError(null);
              }}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {safeNoteLive ? (
            <div className={signal.reviewActions}>
              <Button disabled={busy} onClick={keepSafeNote}>
                {busy ? 'Saving…' : 'Keep standard note'}
              </Button>
              {editButtons}
            </div>
          ) : null}
        </>
      )}

      {!editing ? (
        <TryAgain
          sessionId={sessionId}
          edited={edited}
          draft={draft}
          lead={safeNoteLive ? null : editButtons}
        />
      ) : null}

      {error ? (
        <p className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium" role="alert">
          {error}
        </p>
      ) : null}

      {warnings && warnings.length > 0 ? (
        <div className="bg-warn-bg text-warn rounded-lg px-3 py-2.5 text-sm" role="status">
          <p className="font-medium">Saved. A few things worth a second look:</p>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={`${w.check}:${w.detail}`}>{w.detail}</li>
            ))}
          </ul>
        </div>
      ) : warnings ? (
        <p className="bg-ok-bg text-ok rounded-lg px-3 py-2.5 text-sm font-medium" role="status">
          {draft ? 'Draft saved.' : 'Saved. This is what they will see.'}
        </p>
      ) : null}

      {canRate ? <RatePitch sessionId={sessionId} initial={initialRating} /> : null}
    </section>
  );
}

/**
 * Thumbs up or down on the pitch INSIGNAR wrote — not on the rep's own edit.
 * Until real pitches are judged by people who were in the room, the prompts are
 * tuned blind (§14.5).
 */
function RatePitch({ sessionId, initial }: { sessionId: string; initial: Rating | null }) {
  const [rating, setRating] = useState<number | null>(initial?.rating ?? null);
  const [reason, setReason] = useState(initial?.reason ?? '');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  async function send(value: number, why: string) {
    setStatus('saving');
    try {
      await apiSend(`/api/sessions/${sessionId}/pitch/rating`, 'POST', {
        rating: value,
        reason: why.trim() || undefined,
      });
      setRating(value);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }

  const choice = (value: 1 | -1, label: string, Icon: typeof ThumbsUp) => (
    <button
      type="button"
      onClick={() => send(value, reason)}
      disabled={status === 'saving'}
      aria-pressed={rating === value}
      className={cn(
        'flex h-11 items-center gap-2 rounded-lg border px-3 text-sm font-medium',
        rating === value
          ? 'border-accent bg-accent-soft text-accent'
          : 'border-line bg-surface text-ink-2 hover:bg-surface-2',
      )}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );

  return (
    <div className="border-line-soft flex flex-col gap-2 border-t pt-3">
      <p className={signal.label}>Rate this pitch</p>
      <div className="flex flex-wrap gap-2">
        {choice(1, 'Good', ThumbsUp)}
        {choice(-1, 'Not right', ThumbsDown)}
      </div>

      {rating === -1 ? (
        <div className="flex gap-2">
          <Input
            id="rating-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            placeholder="What was wrong? (optional)"
            className="h-11 text-base"
          />
          <Button
            variant="secondary"
            onClick={() => send(-1, reason)}
            disabled={status === 'saving'}
          >
            Save
          </Button>
        </div>
      ) : null}

      {status === 'saved' ? (
        <p className="text-ok text-[13px]" role="status">
          Thanks — that helps tune the pitches.
        </p>
      ) : status === 'error' ? (
        <p className="text-crit text-[13px]" role="alert">
          Could not save that. Try again.
        </p>
      ) : null}
    </div>
  );
}

const STYLE_CHIPS = ['Shorter', 'Warmer', 'More direct', 'Less formal', 'More formal'] as const;

/**
 * "Rewrite": another AI draft, optionally steered. The steering is a style request
 * only (length, warmth, directness); it never adds a fact, and the same checks run on
 * the new draft. If the rep has written their own pitch, that stays what the prospect
 * sees; the new draft is kept for them to switch to.
 */
function TryAgain({
  sessionId,
  edited,
  draft,
  lead,
}: {
  sessionId: string;
  edited: boolean;
  draft: boolean;
  /** Buttons that share the row with Rewrite. */
  lead?: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [chips, setChips] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      const guidance = [...chips, extra.trim()].filter(Boolean).join('. ').slice(0, 200);
      await apiSend(`/api/sessions/${sessionId}/re-enrich`, 'POST', guidance ? { guidance } : {});
      setMessage(
        draft
          ? 'Rewriting your draft. Refresh in about a minute.'
          : edited
            ? 'Rewriting. Your own pitch stays what they see until you switch.'
            : 'Rewriting. This page updates in about a minute.',
      );
      setOpen(false);
      setChips([]);
      setExtra('');
      router.refresh();
    } catch (caught) {
      setMessage(
        dailyLimitMessage(caught) ?? 'Could not start the rewrite. Try again in a moment.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div>
        <div className="flex flex-wrap gap-2">
          {lead}
          <Button
            variant="secondary"
            className={`min-h-11 px-3 ${signal.buttonCaps}`}
            onClick={() => setOpen(true)}
          >
            Rewrite
          </Button>
        </div>
        {message ? (
          <p className="text-ink-2 mt-2 text-[13px]" role="status">
            {message}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      {lead ? <div className="mb-3 flex flex-wrap gap-2">{lead}</div> : null}
      <div className="border-line bg-surface rounded-xl border p-4">
        <p className="text-ink text-[15px] font-semibold">What should change?</p>
        <p className="text-ink-3 mt-0.5 text-[13px]">
          Optional. It only changes the style, never the facts.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {STYLE_CHIPS.map((chip) => {
            const on = chips.includes(chip);
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={on}
                onClick={() => setChips((c) => (on ? c.filter((x) => x !== chip) : [...c, chip]))}
                className={cn(
                  'rounded-full border px-3 py-2 text-[13px] font-medium',
                  on
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line bg-surface text-ink-2 hover:bg-surface-2',
                )}
              >
                {chip}
              </button>
            );
          })}
        </div>
        <Input
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          maxLength={120}
          placeholder="Anything else? e.g. open with the funding delay"
          className="mt-3"
        />
        <div className="mt-3 flex gap-2">
          <Button onClick={() => void run()} disabled={busy}>
            {busy ? 'Starting…' : 'Rewrite'}
          </Button>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
        {message ? (
          <p className="text-ink-2 mt-2 text-[13px]" role="status">
            {message}
          </p>
        ) : null}
      </div>
    </div>
  );
}
