'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';
import type { NeedCopy, RepAction } from '@/lib/autopilot/copy';
import type { SendKind } from '@/lib/autopilot/types';
import { ApiError, apiSend, NetworkError } from '@/lib/http/client';
import signal from '../signal.module.css';

type Target = { sessionId: string; kind: SendKind; version: number };

/** One reason that stops every message, not just this one. */
const STOPPED: Record<string, string> = {
  paused: 'Autopilot is paused.',
  mailbox: 'Reconnect your email.',
  limit: 'Daily limit reached.',
};

function useAction(target: Target) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: RepAction, extra: { subject?: string; body?: string } = {}) {
    setBusy(true);
    setError(null);
    try {
      await apiSend('/api/autopilot/sends', 'POST', { ...target, action, ...extra });
      router.refresh();
      return true;
    } catch (caught) {
      const code = caught instanceof ApiError ? caught.code : null;
      setError(
        code === 'sending'
          ? 'The send has started.'
          : code === 'sent'
            ? 'It has already gone.'
            : code && code in STOPPED
              ? STOPPED[code]!
              : code === 'changed' || code === 'gone' || code === 'invalid'
                ? 'This has changed. Look again.'
                : caught instanceof NetworkError
                  ? caught.message
                  : "Couldn't save. Try again.",
      );
      if (code) router.refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-crit text-[13px]">
      {text}
    </p>
  ) : null;

/** The one button for something that needs the rep. */
export function NeedButton({ target, copy }: { target: Target; copy: NeedCopy }) {
  const { busy, error, run } = useAction(target);
  if ('href' in copy)
    return (
      <Link href={copy.href} className={signal.roundPill}>
        {copy.button}
      </Link>
    );
  return (
    <span className="grid shrink-0 justify-items-end gap-1">
      <button
        type="button"
        className={signal.roundPill}
        disabled={busy}
        onClick={() => run(copy.action)}
      >
        {busy ? 'Saving…' : copy.button}
      </button>
      <Problem text={error} />
    </span>
  );
}

/** One quiet button: Stop, Hold. */
export function QuietAction({
  target,
  action,
  label,
}: {
  target: Target;
  action: 'stop' | 'hold' | 'bounced';
  label: string;
}) {
  const { busy, error, run } = useAction(target);
  return (
    <span className="grid gap-1">
      <button
        type="button"
        className={signal.roundPill}
        disabled={busy}
        onClick={() => run(action)}
      >
        {busy ? 'Saving…' : label}
      </button>
      <Problem text={error} />
    </span>
  );
}

export function ResumeButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function resume() {
    setBusy(true);
    setError(null);
    try {
      await apiSend('/api/autopilot/settings', 'POST', { paused: false });
      router.refresh();
    } catch {
      setError("Couldn't resume. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span>
      <button type="button" className={signal.roundPill} disabled={busy} onClick={resume}>
        {busy ? 'Resuming…' : 'Resume'}
      </button>
      <Problem text={error} />
    </span>
  );
}

export function SendAllNow({ rows }: { rows: Pick<Target, 'sessionId' | 'version'>[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function send() {
    setBusy(true);
    setStatus('');
    setError(null);
    try {
      const { skipped, failed, stopped } = await apiSend<{
        skipped: number;
        failed: number;
        stopped?: string;
      }>('/api/autopilot/sends', 'POST', { action: 'send_all_now', rows });
      setStatus(
        [
          skipped
            ? `${skipped} skipped because ${skipped === 1 ? 'it changed' : 'they changed'}.`
            : '',
          failed ? `${failed} couldn't be queued.` : '',
          stopped ? STOPPED[stopped] : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch {
      setError("Couldn't queue all emails. Try again.");
    } finally {
      router.refresh();
      setBusy(false);
    }
  }

  if (rows.length < 2 && !status && !error && !busy) return null;
  return (
    <div className="grid justify-items-end gap-1">
      {rows.length >= 2 && (
        <Button type="button" variant="secondary" disabled={busy} onClick={send}>
          {busy ? 'Queuing…' : 'Send all now'}
        </Button>
      )}
      {status && (
        <span role="status" className="text-[13px]">
          {status}
        </span>
      )}
      <Problem text={error} />
    </div>
  );
}

/** The message as it will go. */
export function MessageActions({
  target,
  subject,
  body,
  stop = true,
  sendNow = false,
}: {
  target: Target;
  subject: string;
  body: string;
  stop?: boolean;
  sendNow?: boolean;
}) {
  const [editing, setEditing] = useState<Target | null>(null);
  const { busy, error, run } = useAction(editing ?? target);
  const changed =
    editing &&
    (editing.version !== target.version ||
      editing.sessionId !== target.sessionId ||
      editing.kind !== target.kind);
  const field = `${target.sessionId}-${target.kind}`;

  if (!editing)
    return (
      <>
        <p className="text-ink font-medium">
          <bdi>{subject}</bdi>
        </p>
        <p className="text-ink-2 whitespace-pre-line">{body}</p>
        <p className="text-ink-3 text-[13px]">
          Your links and a way to opt out are added below it.
        </p>
        <Problem text={error} />
        <div className="flex flex-wrap gap-2">
          {sendNow && target.kind === 'first' && (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => run('send_now')}
            >
              Send now
            </Button>
          )}
          {stop ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => run('stop')}>
              {busy ? 'Saving…' : 'Stop'}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => setEditing(target)}
          >
            Edit
          </Button>
        </div>
      </>
    );

  return (
    <form
      className="grid gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (changed || busy) return;
        const form = new FormData(event.currentTarget);
        const saved = await run('edit', {
          subject: String(form.get('subject') ?? ''),
          body: String(form.get('body') ?? ''),
        });
        if (saved) setEditing(null);
      }}
    >
      <Field label="Subject" htmlFor={`${field}-subject`}>
        <Input
          id={`${field}-subject`}
          name="subject"
          defaultValue={subject}
          maxLength={100}
          required
        />
      </Field>
      <Field label="Message" htmlFor={`${field}-body`}>
        <Textarea
          id={`${field}-body`}
          name="body"
          rows={9}
          defaultValue={body}
          maxLength={1500}
          required
        />
      </Field>
      <Problem
        text={
          changed
            ? 'This message changed while you were editing. Copy any edits you want to keep, then cancel to review the latest version.'
            : error
        }
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || Boolean(changed)}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Re-read while the durable worker has results left to publish. */
export function CheckingRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
