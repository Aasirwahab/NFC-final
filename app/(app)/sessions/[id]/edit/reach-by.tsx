'use client';

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, ChevronDown, Share2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import signal from '../../../signal.module.css';
import { ActiveTab } from '../lead-tabs';
import { ApiError, apiSend } from '@/lib/http/client';
import { recheckRequest } from '@/lib/browser/request-recheck';
import { channelLabels, type RequestChannel } from '@/lib/domain/prospect-requests-view';
import { askedWarning, followupPath, type ReachOption } from '@/lib/domain/reach-by';
import {
  HANDOFF_WINDOW_MS,
  nextHandoff,
  sentPromptBack,
  type HandoffPhase,
  type PageEvent,
} from '@/lib/domain/sent-prompt';
import { EMAIL_SUBJECT_MAX } from '@/lib/followup/composer';
import { CONNECTION_NOTE_MAX } from '@/lib/followup/draft';
import type { ReachTarget } from '@/lib/rep/reach';
import { emailEntryHref } from './composer';

/** The rep's edits to the drafts, per lead: kept in this tab until marked sent. */
type Edits = { notes: Partial<Record<RequestChannel, string>>; subject: string | null };
const editsKey = (sessionId: string) => `reach-draft:${sessionId}`;

function readEdits(sessionId: string): Edits | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(editsKey(sessionId)) ?? 'null');
    return value && typeof value.notes === 'object' && value.notes !== null
      ? {
          notes: value.notes,
          subject: typeof value.subject === 'string' ? value.subject : null,
        }
      : null;
  } catch {
    return null;
  }
}

function writeEdits(sessionId: string, value: Edits | null) {
  try {
    if (value) sessionStorage.setItem(editsKey(sessionId), JSON.stringify(value));
    else sessionStorage.removeItem(editsKey(sessionId));
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

/** Channels whose link carries the draft, so the rep can edit it before the hand-off. */
const editable = (channel: RequestChannel) =>
  channel === 'linkedin' || channel === 'email' || channel === 'whatsapp' || channel === 'text';

/** The subject in a server-built mailto link ('' when it has none). */
export function mailSubject(href: string | null | undefined): string {
  const at = href?.indexOf('?') ?? -1;
  if (!href || at < 0) return '';
  try {
    return new URLSearchParams(href.slice(at + 1)).get('subject') ?? '';
  } catch {
    return '';
  }
}

/**
 * The server-built link with the rep's edited words in place of the draft. Only the query is
 * rebuilt, every part percent-encoded as one component; the address the server validated is kept.
 * LinkedIn and calls carry no text in the link.
 */
export function withEdits(
  channel: RequestChannel,
  href: string,
  text: string,
  subject: string,
): string {
  const base = href.split('?')[0]!;
  if (channel === 'email')
    return `${base}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(text)}`;
  if (channel === 'text') return `${base}?body=${encodeURIComponent(text)}`;
  if (channel === 'whatsapp') return `${base}?text=${encodeURIComponent(text)}`;
  return href;
}

const MANUAL_COPY = 'Could not copy. Select the text above and copy it yourself.';
/** A retry within this long of the last check of the ask reuses it (keeps the tap's activation). */
const RETRY_FRESH_MS = 15_000;
const actionLabel: Record<RequestChannel, string> = {
  linkedin: 'Copy draft & open LinkedIn',
  whatsapp: 'Open WhatsApp',
  email: 'Open email',
  call: 'Call',
  text: 'Open Text',
};

/**
 * One lead's follow-up: the channel (the prospect's ask, else the rep's choice for this lead,
 * else the rep's first channel), one main action for it, and a sheet to change it. Nothing here
 * sends anything or marks anything sent by itself: the rep sends by hand, then taps Mark as sent.
 *
 * The channel comes from the server's current answer (`initial`) unless the rep chose one for
 * THIS ask; a new or replaced ask (a different request id) clears the choice and the action state.
 */
export function ReachBy({
  sessionId,
  first,
  initial,
  request,
  options,
  targets,
  shareText,
  metInPerson,
  chips = [],
  movesToWaiting = false,
}: {
  sessionId: string;
  first: string;
  initial: RequestChannel | null;
  /** The prospect's open ask, if any: its id is what the rep's actions are checked against. */
  request: { id: string; channel: RequestChannel; contact: string } | null;
  options: ReachOption[];
  targets: Record<RequestChannel, ReachTarget>;
  shareText: string;
  metInPerson: boolean;
  /** What they raised, shown under the draft. */
  chips?: string[];
  /** Marking this lead sent would put it in Waiting on them (else the sheet makes no promise). */
  movesToWaiting?: boolean;
}) {
  const router = useRouter();
  const sheet = useRef<HTMLDialogElement>(null);
  const sentSheet = useRef<HTMLDialogElement>(null);
  // Where the hand-off to another app has got to; see lib/domain/sent-prompt.
  const phase = useRef<HandoffPhase>('idle');
  /** One check of the ask at a time: a second tap while it runs does nothing. */
  const checking = useRef(false);
  const freshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The real deadline: timers stop while the page is frozen (e.g. the rep is in LinkedIn). */
  const freshUntil = useRef(0);
  const launchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reachButton = useRef<HTMLButtonElement>(null);
  // One send at a time, shared by the dock and the sheet: set before any state can catch up.
  const sending = useRef(false);
  const followActive = useContext(ActiveTab) === 'follow';
  const asked = request?.channel ?? null;
  const requestKey = request?.id ?? '';
  const [override, setOverride] = useState<{ key: string; channel: RequestChannel } | null>(null);
  const channel = override?.key === requestKey ? override.channel : initial;
  // Saves of the choice run one after another, so the last tap is the one that is stored.
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  // The request id the rep marked sent for ('' = no ask). Kept past the ask closing, so the
  // confirmation shows after the refresh; a different ask hides it.
  const [sent, setSent] = useState<string | null>(null);
  const [notes, setNotes] = useState<Partial<Record<RequestChannel, string>>>({});
  // What the rep has done, keyed to the ask and channel it was done for: a late answer for an
  // earlier ask or channel can never arm Mark as sent for the current one.
  const [doneFor, setDoneFor] = useState<{ key: string; kind: 'copied' | 'opened' } | null>(null);
  const actionKey = `${requestKey}|${channel ?? ''}`;
  const done = doneFor?.key === actionKey ? doneFor.kind : null;
  // The ask was confirmed open moments ago, for this ask and channel: a retry may be a plain link.
  const [freshFor, setFreshFor] = useState<string | null>(null);
  const fresh = freshFor === actionKey;
  // Pending actions belong to the token they started under. It moves on when the lead, ask or
  // channel changes and when the dock unmounts, so an abandoned action can never copy or navigate.
  const token = useRef(0);
  // Layout effect: the token moves on as the change commits, before any late answer can act.
  useLayoutEffect(() => {
    token.current += 1;
    phase.current = 'idle';
    clearTimeout(launchTimer.current);
    return () => {
      token.current += 1;
    };
  }, [sessionId, actionKey, followActive]); // leaving Follow up also drops in-flight actions
  // Coming back from the other app asks "Did you send it?", once per hand-off.
  useEffect(() => {
    const onVisibility = () => {
      const event: PageEvent = document.visibilityState === 'visible' ? 'visible' : 'hidden';
      const next = nextHandoff(phase.current, event);
      phase.current = next.phase;
      // Only while Follow up is on show, and only for this lead, ask and channel.
      if (next.ask && followActive) {
        clearTimeout(launchTimer.current);
        setPromptFor({ key: `${sessionId}|${actionKey}`, token: token.current });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [sessionId, actionKey, followActive]);
  useEffect(() => {
    // Back from the other app: a link that went stale while the page was frozen goes now.
    const expire = () => {
      if (document.visibilityState === 'visible' && Date.now() > freshUntil.current)
        setFreshFor(null);
    };
    document.addEventListener('visibilitychange', expire);
    return () => {
      document.removeEventListener('visibilitychange', expire);
      clearTimeout(launchTimer.current);
      clearTimeout(freshTimer.current);
    };
  }, []);
  // Leaving Follow up drops a hand-off that was waiting for its return.
  useEffect(() => {
    if (followActive) return;
    phase.current = nextHandoff(phase.current, 'reset').phase;
    clearTimeout(launchTimer.current);
  }, [followActive]);
  // The save in flight, by operation id: it clears when that save settles, whatever the channel.
  const [busyOp, setBusyOp] = useState<number | null>(null);
  const busy = busyOp !== null;
  const ops = useRef(0);
  const [error, setError] = useState('');
  const [warn, setWarn] = useState(false);
  const [seenKey, setSeenKey] = useState(requestKey);
  if (seenKey !== requestKey) {
    setSeenKey(requestKey);
    // The rep's edited words survive a new or replaced ask; only the action state resets.
    setDoneFor(null);
    setBusyOp(null);
    setWarn(false);
    setError('');
  }
  // The "Did you send it?" sheet belongs to one lead, ask and channel, and to the hand-off token it
  // was asked under (null = closed).
  const [promptFor, setPromptFor] = useState<{ key: string; token: number } | null>(null);
  // The rep's email subject (null = the draft's). Last state hook.
  const [subjectNote, setSubjectNote] = useState<string | null>(null);
  // Edits typed before a reload come back after hydration (the server renders the drafts).
  useEffect(() => {
    const saved = readEdits(sessionId);
    if (!saved) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNotes(saved.notes);
    setSubjectNote(saved.subject);
  }, [sessionId]);
  function invalidateHandoff() {
    token.current += 1;
    phase.current = 'idle';
    setDoneFor(null);
    setFreshFor(null);
    setPromptFor(null);
  }
  function editNote(on: RequestChannel, value: string) {
    invalidateHandoff();
    const next = { ...notes, [on]: value };
    setNotes(next);
    writeEdits(sessionId, { notes: next, subject: subjectNote });
  }
  function editSubject(value: string) {
    invalidateHandoff();
    setSubjectNote(value);
    writeEdits(sessionId, { notes, subject: value });
  }
  const bar = useRef<HTMLDivElement>(null);
  const draftBox = useRef<HTMLTextAreaElement>(null);

  // The bar is fixed to the bottom: tell the page its height so nothing hides behind it and the
  // Save bar sits just above it.
  useEffect(() => {
    const el = bar.current;
    const host = el?.closest<HTMLElement>('[data-reach-host]');
    if (!el || !host) return;
    const observer = new ResizeObserver(() =>
      host.style.setProperty('--reach-bar-height', `${el.offsetHeight}px`),
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      host.style.removeProperty('--reach-bar-height');
    };
  }, []);

  const target = channel ? targets[channel] : null;
  const text = channel ? (notes[channel] ?? target?.text ?? '') : '';
  const over = channel === 'linkedin' && text.length > CONNECTION_NOTE_MAX;
  const draftSubject = mailSubject(channel === 'email' ? target?.href : null);
  const subjectText = subjectNote ?? draftSubject;
  const edited =
    channel !== null &&
    (notes[channel] !== undefined || (channel === 'email' && subjectNote !== null));

  // The draft box grows to show all of its text (CSS field-sizing). Older browsers measure, and
  // measure again once the box is laid out: on a hidden tab it first reads 0 tall.
  useEffect(() => {
    const box = draftBox.current;
    if (!box || CSS.supports('field-sizing', 'content')) return;
    const fit = () => {
      box.style.height = 'auto';
      box.style.height = `${box.scrollHeight}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    return () => watch.disconnect();
  }, [text, channel]);

  async function choose(next: RequestChannel) {
    // The warning only shows once the rep picks something other than what they asked for.
    const other = asked !== null && next !== asked;
    setWarn(other);
    if (!other) sheet.current?.close();
    if (next === channel) return;
    setOverride({ key: requestKey, channel: next });
    setDoneFor(null);
    setError('');
    saves.current = saves.current
      .then(() =>
        apiSend(`/api/sessions/${encodeURIComponent(sessionId)}/channel`, 'POST', {
          channel: next,
        }),
      )
      .then(
        () => undefined,
        () => setError('Could not save this choice. It applies until you leave this screen.'),
      );
  }

  /**
   * The ask on screen may have been withdrawn or replaced since it was drawn. Before opening
   * anything for it, check that this exact request is still open; if not, refresh instead. False
   * also when the dock has moved to another ask or channel meanwhile (nothing is touched then).
   * A confirmed request has the same contact the destination was built from (the check compares
   * it), so the destination used is the verified one.
   */
  async function stillOpen(live: () => boolean): Promise<boolean> {
    if (checking.current) return false;
    checking.current = true;
    try {
      if (request && !(await recheckRequest({ ...request, sessionId }))) {
        if (!live()) return false;
        setFreshFor(null);
        setError('This request has changed or was cancelled. Refreshing.');
        router.refresh();
        return false;
      }
    } catch {
      if (live()) setError('Could not check this request. Please try again in a moment.');
      return false;
    } finally {
      checking.current = false;
    }
    if (!live()) return false;
    const key = actionKey;
    freshUntil.current = Date.now() + RETRY_FRESH_MS;
    setFreshFor(key);
    clearTimeout(freshTimer.current);
    freshTimer.current = setTimeout(
      () => setFreshFor((current) => (current === key ? null : current)),
      RETRY_FRESH_MS,
    );
    return true;
  }

  /** An expired retry: check the exact ask again, then reopen it (no second copy). */
  async function reopen(url: string) {
    const { live } = start();
    setError('');
    if (!(await stillOpen(live)) || !live()) return;
    open(url);
  }

  function open(url: string) {
    arm();
    if (channel === 'linkedin') window.open(url, '_blank', 'noopener,noreferrer');
    else window.location.href = url;
  }

  /**
   * A hand-off to another app has started. The prompt only follows if the page goes away within a
   * few seconds: a blocked popup or an unhandled link must not ask on some later, unrelated return.
   */
  function arm() {
    phase.current = nextHandoff(phase.current, 'handoff').phase;
    clearTimeout(launchTimer.current);
    launchTimer.current = setTimeout(() => {
      phase.current = nextHandoff(phase.current, 'expire').phase;
    }, HANDOFF_WINDOW_MS);
  }

  /** A pending action's view of "still current": checked right before every write or navigation. */
  function start() {
    const started = token.current;
    const captured = actionKey;
    return { captured, live: () => token.current === started };
  }

  async function openLink(href: string) {
    const { captured, live } = start();
    setError('');
    if (!(await stillOpen(live)) || !live()) return;
    setDoneFor({ key: captured, kind: 'opened' });
    arm();
    // Verified: from here a failed launch is retried with a plain link, tapped by the rep.
    window.location.href = href;
  }

  async function copyThenOpen(url: string) {
    const { captured, live } = start();
    setError('');
    if (over) return;
    // Nothing is copied or opened until the ask is confirmed still open. If the browser needs a
    // fresh tap for the clipboard or the tab, the message says so and the link below is that tap.
    if (!(await stillOpen(live))) return;
    const copied = await copyText(text, live);
    if (!live()) return;
    arm();
    window.open(url, '_blank', 'noopener,noreferrer');
    setDoneFor({ key: captured, kind: copied ? 'copied' : 'opened' });
    if (!copied) setError(MANUAL_COPY);
  }

  /** Clipboard access can be missing or refused: never let it throw out of a tap. */
  async function copyText(value: string, live: () => boolean): Promise<boolean> {
    if (!live()) return false;
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      return false;
    }
  }

  async function copyAgain() {
    const { live } = start();
    if (over) return;
    if (!(await stillOpen(live))) return;
    const copied = await copyText(text, live);
    if (live()) setError(copied ? '' : MANUAL_COPY);
  }

  async function markSent(kind: 'sent' | 'met' = 'sent') {
    // The ask this tap was made for: the request and the confirmation both use it.
    const { live } = start();
    if (sending.current) return;
    sending.current = true;
    const requestId = request?.id ?? null;
    const key = requestKey;
    const op = ++ops.current;
    setBusyOp(op);
    setError('');
    try {
      // Sent with an open ask completes that exact request (under the session lock); met in
      // person, and a send nobody asked for, use the follow-up endpoints.
      await apiSend(followupPath(sessionId, kind, requestId), 'POST');
      // Recorded: the edits are done with. A failed save keeps them, on screen and in this tab.
      if (live() && kind === 'sent' && channel) {
        const remaining = { ...notes };
        delete remaining[channel];
        const subject = channel === 'email' ? null : subjectNote;
        writeEdits(
          sessionId,
          Object.keys(remaining).length || subject !== null ? { notes: remaining, subject } : null,
        );
      }
      if (kind === 'sent' && live()) setSent(key);
      router.refresh();
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : 0;
      if (status === 404 && requestId) router.refresh();
      if (!live()) return;
      setError(
        status === 409
          ? 'This follow-up is already closed.'
          : status === 404 && requestId
            ? 'This request has changed or was cancelled. Refreshing.'
            : 'Could not save. Try again.',
      );
    } finally {
      sending.current = false;
      setBusyOp((now) => (now === op ? null : now));
    }
  }

  async function share() {
    sheet.current?.close();
    try {
      const outgoing = channel && editable(channel) ? text : shareText;
      if (navigator.share) await navigator.share({ text: outgoing });
      else await navigator.clipboard.writeText(outgoing);
    } catch {
      /* The rep closed the share sheet: nothing to report. */
    }
  }

  // The hand-off carries exactly what is on screen: the rep's edits, else the server's link as is.
  const link =
    target?.href && channel && edited
      ? withEdits(channel, target.href, text, subjectText)
      : target?.href;
  const askSent =
    promptFor !== null &&
    promptFor.key === `${sessionId}|${actionKey}` &&
    followActive &&
    sent !== requestKey;
  // Layout effect: when the lead, ask, channel or tab moves on, the sheet is gone as it commits.
  useLayoutEffect(() => {
    const dialog = sentSheet.current;
    if (!dialog) return;
    if (askSent && !dialog.open) dialog.showModal();
    if (!askSent && dialog.open) dialog.close();
  }, [askSent]);
  // Met in person with nothing asked: nothing to send. An open ask still gets its action.
  const [resume, setResume] = useState(false);
  const idle = metInPerson && !request && !resume;
  const showSent = sent !== null && (sent === requestKey || requestKey === '');
  return (
    <section aria-label="Follow up" className="my-4 grid gap-3">
      {!idle && channel && target?.text ? (
        <div className="border-line bg-surface rounded-xl border p-4">
          <label
            htmlFor="reach-draft"
            className="text-ink-2 flex justify-between gap-2 font-mono text-[11px] tracking-wide uppercase"
          >
            <span>{channelLabels[channel]} draft</span>
            {channel === 'linkedin' ? (
              <span
                className={`shrink-0 whitespace-nowrap ${over ? 'text-crit' : ''}`}
                aria-live="polite"
              >
                {text.length}/{CONNECTION_NOTE_MAX}
              </span>
            ) : null}
          </label>
          {editable(channel) && link ? (
            <>
              {channel === 'email' ? (
                <input
                  disabled={busy}
                  aria-label="Email subject"
                  dir="auto"
                  value={subjectText}
                  maxLength={EMAIL_SUBJECT_MAX}
                  placeholder="Subject"
                  onChange={(event) => editSubject(event.target.value)}
                  className="border-line text-ink mt-2 min-h-11 w-full rounded-lg border bg-transparent px-3 text-base"
                />
              ) : null}
              <textarea
                id="reach-draft"
                disabled={busy}
                ref={draftBox}
                dir="auto"
                value={text}
                rows={3}
                onChange={(event) => editNote(channel, event.target.value)}
                className="text-ink mt-2 [field-sizing:content] w-full resize-none overflow-hidden bg-transparent text-base"
              />
              {channel === 'linkedin' ? (
                <p className="text-ink-3 font-mono text-[11px] uppercase">
                  Connection notes: {CONNECTION_NOTE_MAX} characters
                </p>
              ) : null}
            </>
          ) : (
            <p
              id="reach-draft"
              dir="auto"
              className="text-ink mt-2 text-base wrap-anywhere whitespace-pre-wrap"
            >
              {target.text}
            </p>
          )}
          {chips.length ? (
            <ul className="mt-3 flex flex-wrap gap-2" aria-label="What they raised">
              {chips.map((chip) => (
                <li
                  key={chip}
                  dir="auto"
                  className="bg-surface-2 text-ink rounded-lg px-3 py-2 text-sm wrap-anywhere"
                >
                  {chip}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-crit text-sm">
          {error}
        </p>
      ) : null}

      <div
        ref={bar}
        className="fixed inset-x-0 bottom-0 z-10 grid gap-1.5 border-t border-[var(--signal-hair)] bg-[var(--signal-ground)] px-[var(--signal-gutter)] pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom,0px))]"
      >
        {idle ? (
          <p role="status" className="text-ink py-2 text-center text-sm">
            {showSent ? 'Marked as sent. Met in person.' : 'Met in person. Nothing to send.'}
            <button
              type="button"
              className="ml-2 min-h-11 underline"
              onClick={() => setResume(true)}
            >
              Write a follow-up
            </button>
          </p>
        ) : (
          <>
            {showSent ? (
              <p role="status" className="text-ink text-sm">
                Marked as sent
                {request ? (
                  <>
                    . <bdi dir="auto">{first}</bdi> will see you replied
                  </>
                ) : null}
                .
              </p>
            ) : done ? (
              <>
                {askSent ? null : (
                  <p role="status" className="text-ink text-sm">
                    {done === 'copied'
                      ? `Draft copied. Paste it in ${channel ? channelLabels[channel] : 'the app'}, then tap Mark as sent.`
                      : `Sent you to ${channel ? channelLabels[channel] : 'the app'}. Did it open? Try again below. Tap Mark as sent once you've ${channel === 'call' ? 'called' : 'sent it'}.`}
                  </p>
                )}
                {link && !request ? (
                  // No ask to go stale: a plain link that navigates in the tap itself.
                  <a
                    href={link}
                    {...(channel === 'linkedin'
                      ? { target: '_blank', rel: 'noopener noreferrer' }
                      : {})}
                    onClick={() => {
                      arm();
                    }}
                    className="text-ink-2 inline-flex min-h-11 items-center text-sm underline"
                  >
                    Did it open? Try again.
                  </a>
                ) : link ? (
                  // An ask: no live href to long-press. Within RETRY_FRESH_MS of the last check it
                  // opens in the tap itself (keeps the browser's activation); later it checks first.
                  <button
                    type="button"
                    onClick={() => {
                      if (fresh && Date.now() <= freshUntil.current) open(link);
                      else void reopen(link);
                    }}
                    className="text-ink-2 inline-flex min-h-11 items-center text-sm underline"
                  >
                    Did it open? Try again.
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`${signal.primary} w-full`}
                  disabled={busy}
                  onClick={() => markSent()}
                >
                  {busy ? 'Saving…' : 'Mark as sent'}
                </button>
              </>
            ) : channel && link ? (
              channel === 'linkedin' ? (
                <>
                  <button
                    type="button"
                    className={`${signal.primary} w-full`}
                    disabled={over}
                    onClick={() => void copyThenOpen(link)}
                  >
                    {actionLabel.linkedin}
                  </button>
                  {target?.search ? (
                    <p className="text-ink-2 text-center text-sm">
                      No profile link yet, so this opens a LinkedIn search for their name.
                    </p>
                  ) : null}
                </>
              ) : request ? (
                <button
                  type="button"
                  className={`${signal.primary} w-full`}
                  onClick={() => void openLink(link)}
                >
                  {actionLabel[channel]}
                  {first !== 'They' && channel === 'call' ? (
                    <>
                      {' '}
                      <bdi dir="auto">{first}</bdi>
                    </>
                  ) : null}
                </button>
              ) : (
                <a
                  href={link}
                  onClick={() => {
                    arm();
                    setDoneFor({ key: actionKey, kind: 'opened' });
                  }}
                  className={`${signal.primary} w-full`}
                >
                  {actionLabel[channel]}
                  {first !== 'They' && channel === 'call' ? (
                    <>
                      {' '}
                      <bdi dir="auto">{first}</bdi>
                    </>
                  ) : null}
                </a>
              )
            ) : channel === 'email' ? (
              // No address yet: a visible way to add one the prospect gave, then back here. Edits
              // typed so far stay in this tab (sessionStorage); nothing is guessed or sent.
              <div className="grid gap-1">
                <p className="text-ink-2 text-sm">
                  No email address for <bdi dir="auto">{first}</bdi> yet. Add only one they gave you
                  or agreed to share. We never guess it.
                </p>
                <a href={emailEntryHref(sessionId)} className={`${signal.primary} w-full`}>
                  Add their email address
                </a>
              </div>
            ) : channel ? (
              <p className="text-ink-2 text-sm">
                There is no {channelLabels[channel]} detail for <bdi dir="auto">{first}</bdi> yet.
                Pick another way below.
              </p>
            ) : null}
            <div className="flex gap-2">
              {done === 'copied' ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="flex-1"
                  disabled={over}
                  onClick={() => void copyAgain()}
                >
                  Copy again
                </Button>
              ) : null}
              <Button
                ref={reachButton}
                type="button"
                variant="secondary"
                className={`min-h-11 min-w-0 flex-1 ${signal.buttonCaps}`}
                aria-haspopup="dialog"
                onClick={() => {
                  setWarn(false);
                  sheet.current?.showModal();
                }}
              >
                Reach by
                {done === 'copied' ? '' : ` ${channel ? channelLabels[channel] : 'Choose'}`}
                <ChevronDown size={16} aria-hidden="true" />
              </Button>
            </div>
          </>
        )}
      </div>

      <dialog
        ref={sheet}
        aria-labelledby="reach-title"
        className="bg-surface text-ink m-0 mt-auto w-full max-w-none rounded-t-2xl p-5 backdrop:bg-black/60"
      >
        <div className="flex items-center justify-between">
          <h2 id="reach-title" className="text-lg font-semibold">
            Reach {first === 'They' ? 'them' : <bdi dir="auto">{first}</bdi>} by
          </h2>
          <button
            type="button"
            aria-label="Close"
            className="flex size-11 items-center justify-center"
            onClick={() => sheet.current?.close()}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="text-ink-2 text-sm">Changes this lead only.</p>
        <div role="radiogroup" aria-label="Reach by" className="mt-3 grid gap-2">
          {options.map((option) => (
            <label
              key={option.channel}
              className="border-line has-[:checked]:border-ink flex min-h-14 items-center gap-3 rounded-xl border px-4 py-2"
            >
              <input
                type="radio"
                name="reach-by"
                className="accent-ink"
                checked={option.channel === channel}
                onChange={() => void choose(option.channel)}
              />
              <span>
                <span className="block font-semibold">{option.label}</span>
                {option.askedNote ? (
                  <span className="text-ink-2 block text-sm">{option.askedNote}</span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
        {asked ? (
          <p
            role={warn ? 'status' : undefined}
            className="border-line text-ink-2 mt-3 rounded-xl border p-3 text-sm"
          >
            {askedWarning(first, asked)}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void share()}
          className="border-line mt-3 flex min-h-14 w-full items-center gap-3 border-t py-2 text-left"
        >
          <Share2 size={20} aria-hidden="true" />
          <span>
            <span className="block font-semibold">Share another way…</span>
            <span className="text-ink-2 block text-sm">Opens your phone’s share sheet</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            sheet.current?.close();
            void markSent('met');
          }}
          className="border-line flex min-h-14 w-full items-center gap-3 border-t py-2 text-left"
        >
          <span aria-hidden="true" className="w-5 text-center">
            ✓
          </span>
          <span>
            <span className="block font-semibold">Mark as met in person</span>
            <span className="text-ink-2 block text-sm">Nothing to send</span>
          </span>
        </button>
      </dialog>

      <dialog
        ref={sentSheet}
        aria-labelledby="sent-title"
        onClose={() => {
          setPromptFor(null);
          // Back to a control the rep can see, not to whatever had focus before they left.
          reachButton.current?.focus();
        }}
        className="bg-surface text-ink m-0 mt-auto w-full max-w-none rounded-t-2xl p-5 backdrop:bg-black/60"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="sent-title" className="text-xl font-semibold" dir="auto">
              Did you send it to {first === 'They' ? 'them' : <bdi dir="auto">{first}</bdi>}?
            </h2>
            <p className="text-ink-2 text-sm">{sentPromptBack(channel)}</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            className="flex size-11 shrink-0 items-center justify-center"
            onClick={() => sentSheet.current?.close()}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="secondary"
            className="min-h-14"
            onClick={() => sentSheet.current?.close()}
          >
            Not yet
          </Button>
          <button
            type="button"
            className={`${signal.primary} !normal-case`}
            disabled={busy}
            onClick={() => {
              sentSheet.current?.close();
              // Only for the hand-off this sheet was asked under.
              if (promptFor && promptFor.token === token.current) void markSent('sent');
            }}
          >
            <Check size={18} aria-hidden="true" />
            Sent
          </button>
        </div>
        {movesToWaiting ? (
          <p className="text-ink-2 mt-3 text-sm" dir="auto">
            Sent moves {first === 'They' ? 'them' : <bdi dir="auto">{first}</bdi>} to Waiting on
            them.
          </p>
        ) : null}
      </dialog>
    </section>
  );
}
