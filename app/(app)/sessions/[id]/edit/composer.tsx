'use client';
import s from './session.module.css';
import { tomorrow } from './session-layout';

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import signal from '../../../signal.module.css';
import { ApiError, apiSend } from '@/lib/http/client';
import { openContactTab } from '@/lib/browser/open-contact';
import { sameRequest, type RequestSnapshot } from '@/lib/domain/prospect-requests-view';
import { HANDOFF_WINDOW_MS } from '@/lib/domain/sent-prompt';
import { emailEntryHref } from '@/lib/domain/lead-tabs';
import { followupPath } from '@/lib/domain/reach-by';
import {
  composerChannelLabels,
  composerChannels,
  copiesFirst,
  detailsField,
  EMAIL_BODY_MAX_WORDS,
  EMAIL_SUBJECT_MAX,
  handoffBlock,
  pinnedOwnKey,
  handoffHref,
  handoffLabel,
  LINKEDIN_NOTE_MAX,
  REMINDER_COPY,
  wordCount,
  type ComposerChannel,
  type ComposerContacts,
} from '@/lib/followup/composer';
import type { ComposerState, HistoryItem } from '@/lib/followup/store';
import { ActiveTab } from '../lead-tabs';
import { ASK_CHANGED, CHECK_FAILED, CONTACT_CHECK_MS, useContactCheck } from './contact-check';

type Ai = { body: string; subject: string | null; versionId: string | null };
type Refine = 'shorter' | 'friendlier' | 'mention';
const isPast = (date: Date) => date.getTime() <= Date.now();

function storageKey(sessionId: string, channel: ComposerChannel) {
  return `followup-own:${sessionId}:${channel}`;
}

function readOwn(
  sessionId: string,
  channel: ComposerChannel,
): { body: string; subject: string } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey(sessionId, channel)) ?? 'null');
    return value && typeof value.body === 'string' && typeof value.subject === 'string'
      ? value
      : null;
  } catch {
    return null;
  }
}

function writeOwn(
  sessionId: string,
  channel: ComposerChannel,
  value: { body: string; subject: string } | null,
) {
  try {
    const key = storageKey(sessionId, channel);
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

/** The channel the rep left to fill in a detail for: Follow up reopens on it for a while. */
const RETURN_MS = 30 * 60_000;
const returnKey = (sessionId: string) => `followup-return:${sessionId}`;

export function rememberReturn(sessionId: string, channel: ComposerChannel) {
  try {
    sessionStorage.setItem(returnKey(sessionId), JSON.stringify({ channel, at: Date.now() }));
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

/** Read-only, so a repeated effect gives the same answer. Expired or malformed reads as null. */
export function readReturn(sessionId: string, now = Date.now()): ComposerChannel | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(returnKey(sessionId)) ?? 'null');
    if (!value || typeof value.at !== 'number' || now - value.at > RETURN_MS) return null;
    return (composerChannels as readonly string[]).includes(value.channel)
      ? (value.channel as ComposerChannel)
      : null;
  } catch {
    return null;
  }
}

export function clearReturn(sessionId: string) {
  try {
    sessionStorage.removeItem(returnKey(sessionId));
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

const historyLabel: Record<HistoryItem['kind'], string> = {
  handed_off: 'Opened',
  not_sent: 'Not sent',
  marked_sent: 'Marked sent',
  marked_replied: 'Marked replied',
  marked_booked: 'Marked booked',
};

const chip =
  'border-line text-ink inline-flex min-h-11 items-center rounded-full border px-4 text-sm touch-manipulation select-none active:bg-surface-2 disabled:opacity-50';
const quiet =
  'text-ink-2 inline-flex min-h-11 items-center text-sm underline touch-manipulation select-none';

/**
 * One composer per lead (v0.4): the app's draft or the rep's own words, one channel at a time
 * with Change channel, and a hand-off to the rep's own app. Nothing is sent from here. Every
 * hand-off is recorded against the exact version and channel, and "Did you send it?" stays until
 * the rep answers it (it comes back from the server on every visit).
 */
export function Composer({
  sessionId,
  first,
  nextName,
  contacts,
  initialChannel,
  directLinkedin = false,
  ai: initialAi,
  pinned,
  point,
  state,
  closed,
  request,
  timeZone,
}: {
  sessionId: string;
  first: string;
  nextName?: string;
  contacts: ComposerContacts;
  initialChannel: ComposerChannel;
  directLinkedin?: boolean;
  /** The app's draft per channel: the latest stored AI version, else the template (not yet stored). */
  ai: Record<ComposerChannel, Ai>;
  /** Opened from Today's reminder: the exact version (and its channel) the reminder pinned. */
  pinned: {
    versionId: string;
    channel: ComposerChannel;
    origin: 'ai' | 'own';
    body: string;
    subject: string | null;
  } | null;
  /** The approved point Mention may add; null = no Mention button. */
  point: string | null;
  state: ComposerState;
  closed: 'replied' | 'booked' | 'dropped' | null;
  /** The prospect's open ask: marking sent also completes it. */
  request: RequestSnapshot | null;
  timeZone: string;
}) {
  const router = useRouter();
  const followActive = useContext(ActiveTab) === 'follow';
  const sheet = useRef<HTMLDialogElement>(null);
  const api = `/api/sessions/${encodeURIComponent(sessionId)}/followup/compose`;
  const them = first === 'They' ? 'them' : first;

  const [confirmed, confirmSend] = useState(false);
  const [channel, setChannel] = useState(initialChannel);
  const [mode, setMode] = useState<'ai' | 'own'>(
    (pinned?.origin ?? state.latest[initialChannel]?.origin) === 'own' ? 'own' : 'ai',
  );
  const [ai, setAi] = useState<Record<ComposerChannel, Ai>>(
    pinned?.origin === 'ai'
      ? {
          ...initialAi,
          [pinned.channel]: {
            body: pinned.body,
            subject: pinned.subject,
            versionId: pinned.versionId,
          },
        }
      : initialAi,
  );
  // The rep's own words survive a channel change: one text, one subject.
  const ownStart =
    pinned?.origin === 'own'
      ? pinned
      : Object.values(state.latest)
          .filter((v) => v?.origin === 'own')
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [own, setOwn] = useState(ownStart?.body ?? '');
  const [subject, setSubject] = useState(
    ownStart ? (ownStart.subject ?? '') : (initialAi.email.subject ?? ''),
  );
  useEffect(() => {
    // Back from adding a detail in Details: reopen the channel the rep left from, with their words.
    const back = pinned ? null : readReturn(sessionId);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (back) setChannel(back);
    const saved = pinned ? null : readOwn(sessionId, back ?? initialChannel);
    if (saved) {
      // Restore after hydration, without replacing the server-rendered markup.

      setOwn(saved.body);
      setSubject(saved.subject);
      setMode('own');
    }
  }, [sessionId, initialChannel, pinned]);
  const ownSaved = useRef<{ key: string; id: string } | null>(
    pinnedOwnKey(
      ownStart
        ? { ...ownStart, versionId: 'versionId' in ownStart ? ownStart.versionId : ownStart.id }
        : null,
    ),
  );
  const [previous, setPrevious] = useState<Partial<Record<ComposerChannel, Ai>>>({});
  const [pending, setPending] = useState(state.pending);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [due, setDue] = useState('');
  // The server has rechecked and the link is built from the saved version; the next tap opens it.
  const [ready, setReady] = useState<{ key: string; versionId: string; until: number } | null>(
    null,
  );
  const stopWatching = useRef<(() => void) | null>(null);
  const draftToken = useRef(0);

  const body = mode === 'ai' ? ai[channel].body : own;
  const subj = channel === 'email' ? (mode === 'ai' ? ai.email.subject : subject) : null;
  const block = handoffBlock(channel, body, subj);
  const reachable = Boolean(contacts[channel]);
  const href = handoffHref(channel, contacts, body, subj);
  const key = JSON.stringify([
    sessionId,
    channel,
    body,
    subj,
    href,
    request?.id,
    request?.channel,
    request?.contact,
  ]);
  const context = JSON.stringify([key, followActive, closed]);
  const [seenContext, setSeenContext] = useState(context);
  if (seenContext !== context) {
    setSeenContext(context);
    if (ready) setReady(null);
  }
  const live = followActive && !closed && ready?.key === key ? ready : null;
  useLayoutEffect(
    () => () => {
      draftToken.current++;
      stopWatching.current?.();
    },
    [key, closed, followActive],
  );
  const confirmation = useContactCheck({
    key: live ? JSON.stringify([key, live.versionId, live.until]) : null,
    initialUntil: live?.until,
    checkOnShow: false,
    check: () => checkVersion(live!.versionId),
    rejected: (reason, refresh) => {
      setMessage(reason);
      if (refresh) {
        setReady(null);
        router.refresh();
      }
    },
    confirmed: () => setMessage(''),
  });

  /**
   * Customise the suggested draft: its body (and email subject) become the rep's own words, kept
   * in this tab until saved. Replacing words the rep already typed asks first.
   */
  function editDraft() {
    const next = {
      body: ai[channel].body,
      subject: channel === 'email' ? (ai.email.subject ?? '') : subject,
    };
    const same = own === next.body && (channel !== 'email' || subject === next.subject);
    if (own.trim() && !same && !window.confirm('Replace your own words with the suggested draft?'))
      return;
    setOwn(next.body);
    setSubject(next.subject);
    setMode('own');
    setReady(null);
    writeOwn(sessionId, channel, next);
  }

  /**
   * Leaving for Details to add a missing detail: keep the rep's words in this tab and remember the
   * channel, so Follow up reopens on it. Nothing is sent, saved to the server or guessed here.
   */
  function leaveForDetails() {
    if (mode === 'own' && (own.trim() || subject.trim()))
      writeOwn(sessionId, channel, { body: own, subject });
    rememberReturn(sessionId, channel);
  }
  const detailsHref =
    channel === 'email'
      ? emailEntryHref(sessionId)
      : `/sessions/${encodeURIComponent(sessionId)}/edit?tab=details#${detailsField[channel]}`;

  /** Change channel without losing the rep's words: they stay saved in this tab for `from`. */
  function switchChannel(to: ComposerChannel) {
    clearReturn(sessionId);
    if (mode === 'own' && own.trim()) writeOwn(sessionId, channel, { body: own, subject });
    const saved = readOwn(sessionId, to);
    if (saved) {
      setOwn(saved.body);
      setSubject(saved.subject);
    }
    setChannel(to);
    setMessage('');
  }

  async function run<T>(label: string, work: () => Promise<T>): Promise<T | null> {
    if (busy) return null;
    setBusy(label);
    setMessage('');
    try {
      return await work();
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : 0;
      setReady(null);
      if (caught instanceof ApiError && caught.code === 'ask_changed') {
        setMessage(ASK_CHANGED);
        router.refresh();
        return null;
      }
      setMessage(
        caught instanceof ApiError && caught.message === 'past_reminder'
          ? 'Pick a time in the future.'
          : status === 409
            ? 'This follow-up could not be updated. It may be closed; refresh and try again.'
            : status === 429 && caught instanceof ApiError
              ? caught.message
              : status === 422 && caught instanceof ApiError && channel === 'linkedin'
                ? 'LinkedIn needs a confirmed profile. Confirm it in Details first.'
                : status === 422 &&
                    caught instanceof ApiError &&
                    caught.message === 'contact_unavailable'
                  ? 'The contact detail is no longer available. Update it in Details.'
                  : 'Could not save. Try again.',
      );
      return null;
    } finally {
      setBusy(null);
    }
  }

  /** The stored version of what is on screen (stored now if it is not yet). */
  async function version(): Promise<string> {
    if (mode === 'ai') {
      const known = ai[channel].versionId;
      if (known) return known;
      const saved = await apiSend<{ version: string; body: string; subject: string | null }>(
        api,
        'POST',
        { action: 'ai', channel },
      );
      setAi((now) => ({
        ...now,
        [channel]: { body: saved.body, subject: saved.subject, versionId: saved.version },
      }));
      return saved.version;
    }
    const key = JSON.stringify([channel, own, subj]);
    if (ownSaved.current?.key === key) return ownSaved.current.id;
    const saved = await apiSend<{ version: string }>(api, 'POST', {
      action: 'own',
      channel,
      body: own,
      ...(channel === 'email' ? { subject: subj } : {}),
    });
    ownSaved.current = { key, id: saved.version };
    const stored = readOwn(sessionId, channel);
    if (stored?.body === own && stored.subject === subject) writeOwn(sessionId, channel, null);
    return saved.version;
  }

  async function checkVersion(versionId: string) {
    try {
      const checked = await apiSend<{ contacts: ComposerContacts; ask: RequestSnapshot | null }>(
        api,
        'POST',
        { action: 'handoff', versionId, expectedAsk: request },
      );
      if (!sameRequest(request, checked.ask)) return ASK_CHANGED;
      const link = handoffHref(channel, checked.contacts, body, subj);
      return link === href ? null : 'The contact detail changed. Refreshing.';
    } catch (caught) {
      if (caught instanceof ApiError && [404, 409, 422].includes(caught.status)) {
        if (caught.code === 'ask_changed') return ASK_CHANGED;
        const checked = caught.data as { ask?: RequestSnapshot | null } | undefined;
        return checked?.ask !== undefined && !sameRequest(request, checked.ask)
          ? ASK_CHANGED
          : 'This follow-up or its contact details changed. Refreshing.';
      }
      throw caught;
    }
  }

  async function logHandoff(versionId: string) {
    const logged = await apiSend<{ id: string }>(api, 'POST', {
      action: 'event',
      kind: 'handed_off',
      versionId,
      expectedAsk: request,
    });
    setPending({ handoffId: logged.id, versionId, channel, at: new Date().toISOString() });
  }

  /** Reserve a tab during the LinkedIn tap, then navigate only after checking the recipient. */
  async function prepare() {
    if (!href || busy) return;
    const started = draftToken.current;
    const direct = directLinkedin && channel === 'linkedin';
    if (direct) void copyDraft();
    const popup = direct ? window.open('', '_blank') : null;
    try {
      if (popup) popup.opener = null;
    } catch {
      // Some in-app browsers refuse; the tab still works.
    }
    let opened = false;
    try {
      await run('prepare', async () => {
        const id = await version();
        const until = Date.now() + CONTACT_CHECK_MS;
        const reason = await checkVersion(id);
        if (draftToken.current !== started) return;
        if (reason) {
          setReady(null);
          setMessage(reason);
          router.refresh();
        } else if (Date.now() >= until) {
          setReady(null);
          setMessage(CHECK_FAILED);
        } else if (popup && !popup.closed) {
          popup.location.replace(href);
          opened = true;
          try {
            await logHandoff(id);
          } catch (caught) {
            if (caught instanceof ApiError) throw caught;
            // LinkedIn is open but we lost signal: ask again so Autopilot learns of it.
            await new Promise((resolve) => setTimeout(resolve, 1500));
            try {
              await logHandoff(id);
            } catch {
              setMessage(
                'LinkedIn opened, but that was not saved. Tap again once you have signal.',
              );
            }
          }
        } else {
          setReady({ key, versionId: id, until });
        }
      });
    } finally {
      if (!opened) popup?.close();
    }
  }

  function recordHandoff(versionId: string) {
    void run('handoff', () => logHandoff(versionId));
  }

  function watchLaunch(versionId: string) {
    stopWatching.current?.();
    function onVisibility() {
      if (document.visibilityState !== 'hidden') return;
      stopWatching.current?.();
      recordHandoff(versionId);
    }
    const timer = setTimeout(() => stopWatching.current?.(), HANDOFF_WINDOW_MS);
    stopWatching.current = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      stopWatching.current = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
  }

  /** The preceding prepare step checked this version and recipient. Open inside this tap. */
  function open() {
    if (!live || !href || busy) return;
    if (!confirmation.fresh()) {
      setMessage('Checking this follow-up…');
      void confirmation.verify(true);
      return;
    }
    confirmation.hideLink();
    stopWatching.current?.();
    void copyDraft();
    if (channel === 'linkedin' || channel === 'whatsapp') {
      if (openContactTab(href)) recordHandoff(live.versionId);
      else confirmation.showLink();
    } else {
      watchLaunch(live.versionId);
      window.location.assign(href);
    }
  }

  async function copyDraft() {
    if (!copiesFirst(channel)) return;
    try {
      await navigator.clipboard.writeText(body);
    } catch {
      setMessage('Could not copy. Select the text and copy it yourself.');
    }
  }

  async function answer(sent: boolean) {
    const asked = pending;
    if (!asked) return;
    await run('answer', async () => {
      await apiSend(api, 'POST', {
        action: 'event',
        kind: sent ? 'marked_sent' : 'not_sent',
        handoffId: asked.handoffId,
      });
      if (sent) {
        writeOwn(sessionId, asked.channel, null);
        clearReturn(sessionId);
      }
      // An open ask from the prospect is completed by the send, as before.
      if (sent && request)
        await apiSend(followupPath(sessionId, 'sent', request.id), 'POST').catch(() => undefined);
      confirmSend(sent);
      setPending(null);
      router.refresh();
    });
  }

  async function outcome(kind: 'marked_replied' | 'marked_booked') {
    if (
      !window.confirm(
        kind === 'marked_replied' ? 'Mark this lead as replied?' : 'Mark this lead as booked?',
      )
    )
      return;
    await run(kind, async () => {
      await apiSend(api, 'POST', { action: 'event', kind });
      router.refresh();
    });
  }

  async function refine(kind: Refine) {
    await run(kind, async () => {
      const id = await version();
      try {
        const next = await apiSend<{ version: string; body: string; subject: string | null }>(
          api,
          'POST',
          { action: 'refine', versionId: id, kind },
        );
        setPrevious((now) => ({ ...now, [channel]: { ...ai[channel], versionId: id } }));
        setAi((now) => ({
          ...now,
          [channel]: { body: next.body, subject: next.subject, versionId: next.version },
        }));
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 422) {
          setReady(null);
          setMessage(
            caught.message === 'already_short'
              ? 'Already short.'
              : 'Could not rewrite that safely. Kept the last version.',
          );
          return;
        }
        throw caught;
      }
    });
  }

  async function remind(when = new Date(due)) {
    if (Number.isNaN(when.getTime())) return setMessage('Pick a date and time.');
    if (isPast(when)) return setMessage('Pick a time in the future.');
    await run('remind', async () => {
      const id = await version();
      await apiSend(api, 'POST', {
        action: 'remind',
        versionId: id,
        dueAt: when.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || timeZone,
      });
      setDue('');
      router.refresh();
    });
  }

  const when = (iso: string, zone = timeZone) =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: zone,
    }).format(new Date(iso));

  const counter =
    channel === 'linkedin'
      ? `${body.length}/${LINKEDIN_NOTE_MAX}`
      : channel === 'email'
        ? `${wordCount(body)}/${EMAIL_BODY_MAX_WORDS} words`
        : null;

  return (
    <section aria-label="Follow up" className={s.stack}>
      {confirmed && !pending && (
        <p role="status">
          {nextName ? (
            <>
              Sent. Next: <bdi>{nextName}</bdi>
            </>
          ) : (
            'Sent.'
          )}
        </p>
      )}
      {pending && !closed ? (
        <div role="status" className="border-ink bg-surface rounded-xl border-2 p-4">
          <p className="text-ink font-semibold">
            Did you send it to <bdi dir="auto">{them}</bdi>?
          </p>
          <p className="text-ink-2 text-sm">
            {composerChannelLabels[pending.channel]} · opened {when(pending.at)}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              className={`${chip} justify-center`}
              disabled={busy !== null}
              onClick={() => void answer(false)}
            >
              Not yet
            </button>
            <button
              type="button"
              className={`${signal.primary} w-full`}
              disabled={busy !== null}
              onClick={() => void answer(true)}
            >
              Yes, I sent it
            </button>
          </div>
        </div>
      ) : null}

      {!closed ? (
        <div className="min-w-0">
          <div className={s.channels}>
            {composerChannels.map((c) => (
              <button key={c} aria-pressed={c === channel} onClick={() => switchChannel(c)}>
                {composerChannelLabels[c]}
              </button>
            ))}
          </div>{' '}
          {channel === 'email' ? (
            <label className="mt-3 block">
              <span className="text-ink-2 font-mono text-[11px] tracking-wide uppercase">
                Subject
              </span>
              {mode === 'own' ? (
                <input
                  disabled={busy !== null}
                  value={subject}
                  maxLength={EMAIL_SUBJECT_MAX}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    writeOwn(sessionId, channel, { body: own, subject: e.target.value });
                  }}
                  className="border-line text-ink mt-1 min-h-11 w-full rounded-lg border bg-transparent px-3 text-base"
                />
              ) : (
                <span className="text-ink mt-1 block text-base wrap-anywhere">
                  {ai.email.subject}
                </span>
              )}
            </label>
          ) : null}
          <div className="mt-3">
            <div className="text-ink-2 flex justify-between gap-2 font-mono text-[11px] tracking-wide uppercase">
              <label htmlFor="composer-body">Message</label>
              {counter ? (
                <span aria-live="polite" className={block && mode === 'own' ? 'text-crit' : ''}>
                  {counter}
                </span>
              ) : null}
            </div>
            {mode === 'own' ? (
              <textarea
                id="composer-body"
                dir="auto"
                rows={5}
                value={own}
                onChange={(e) => {
                  setOwn(e.target.value);
                  writeOwn(sessionId, channel, { body: e.target.value, subject });
                }}
                placeholder={`Write to ${them} in your own words`}
                className="border-line text-ink mt-1 [field-sizing:content] min-h-32 w-full resize-none rounded-lg border bg-transparent p-3 text-base"
              />
            ) : (
              <p
                id="composer-body"
                dir="auto"
                className="text-ink mt-1 text-base wrap-anywhere whitespace-pre-wrap"
              >
                {ai[channel].body}
              </p>
            )}
          </div>
          {block && (mode === 'own' || body) ? (
            <p className="text-crit mt-3 text-sm">{block}</p>
          ) : null}
          {!reachable && channel === 'email' ? (
            <div role="note" className="border-line mt-3 rounded-lg border p-3 text-sm">
              <p className="text-ink">
                No email address for <bdi dir="auto">{them}</bdi> yet.
              </p>
              <p className="text-ink-2 mt-1">
                Add only an address <bdi dir="auto">{them}</bdi> gave you or agreed to share. We
                never guess it. Your draft stays here, and nothing is sent until you send it.
              </p>
              <a
                className="text-ink inline-flex min-h-11 items-center font-semibold underline"
                href={detailsHref}
                onClick={leaveForDetails}
              >
                Add their email address
              </a>
            </div>
          ) : !reachable ? (
            <p className="text-ink-2 mt-3 text-sm">
              No {composerChannelLabels[channel]} detail for <bdi dir="auto">{them}</bdi> yet.{' '}
              <a
                className="text-ink inline-flex min-h-11 items-center underline"
                href={detailsHref}
                onClick={leaveForDetails}
              >
                Add it in Details
              </a>
            </p>
          ) : null}
          <button
            type="button"
            className={`${signal.primary} mt-3 w-full ${!href ? 'bg-surface-2! text-ink-3! bg-none! shadow-none!' : ''}`}
            disabled={busy !== null}
            aria-disabled={!href}
            onClick={() => {
              if (!href) {
                if (!reachable) {
                  leaveForDetails();
                  router.push(detailsHref);
                } else document.getElementById('composer-body')?.focus();
                return;
              }
              if (live) open();
              else void prepare();
            }}
          >
            {busy === 'prepare'
              ? 'Checking…'
              : live || (directLinkedin && channel === 'linkedin' && reachable)
                ? handoffLabel[channel]
                : !reachable && channel === 'email'
                  ? 'Add email address'
                  : `Get ${composerChannelLabels[channel]} ready`}
          </button>
          {href && live && confirmation.offerLink ? (
            <a
              href={href}
              target={channel === 'linkedin' || channel === 'whatsapp' ? '_blank' : undefined}
              rel="noopener noreferrer"
              className="underline"
              onClick={(event) => {
                if (!confirmation.fresh() || busy) {
                  event.preventDefault();
                  if (!busy) void confirmation.verify(true);
                  return;
                }
                confirmation.hideLink();
                void copyDraft();
                watchLaunch(live.versionId);
              }}
            >
              {handoffLabel[channel]}
            </a>
          ) : null}
          {live ? (
            <p role="status" className="text-ink-2 mt-2 text-sm">
              Ready. Tap to open. Did not open? Tap again.
            </p>
          ) : null}
          {channel === 'sms' ? (
            <p className="text-ink-2 mt-2 text-sm">
              Messages opens empty on some phones: paste the copied text.
            </p>
          ) : null}
        </div>
      ) : null}

      {message ? (
        <p role="alert" className="text-crit text-sm">
          {message}
        </p>
      ) : null}

      {closed ? (
        <p role="status" className="text-ink text-sm">
          {closed === 'replied'
            ? 'Reply recorded.'
            : closed === 'dropped'
              ? 'This lead opted out.'
              : 'Booking confirmed.'}{' '}
          No more reminders for this lead.
          {closed === 'replied' ? (
            <button
              type="button"
              className={`${quiet} ml-3`}
              disabled={busy !== null}
              onClick={() =>
                void run('undo-replied', async () => {
                  await apiSend(api, 'POST', { action: 'undo_replied' });
                  router.refresh();
                })
              }
            >
              Undo
            </button>
          ) : null}
        </p>
      ) : (
        <div className="min-w-0">
          <button
            className={s.pill}
            disabled={busy !== null || !body.trim() || Boolean(block)}
            onClick={() => void remind(tomorrow(new Date()))}
          >
            Remind me tomorrow
          </button>
          <details>
            <summary>More</summary>{' '}
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-ink font-semibold">{composerChannelLabels[channel]}</h2>
              <button
                type="button"
                className={quiet}
                aria-haspopup="dialog"
                onClick={() => sheet.current?.showModal()}
              >
                Change channel
              </button>
            </div>
            <div
              role="radiogroup"
              aria-label="Who writes it"
              className="mt-2 grid grid-cols-2 gap-2"
            >
              {(['ai', 'own'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => {
                    // Nothing typed yet: start from the suggested draft rather than a blank box.
                    if (m === 'own' && mode === 'ai' && !own.trim()) editDraft();
                    else setMode(m);
                  }}
                  className={`${chip} justify-center ${mode === m ? 'border-ink bg-surface-2 font-semibold' : ''}`}
                >
                  {m === 'ai' ? 'Suggested draft' : 'My own words'}
                </button>
              ))}
            </div>
            {mode === 'ai' ? (
              <div className="mt-3 flex flex-wrap gap-2" aria-label="Refine">
                <button
                  type="button"
                  className={chip}
                  disabled={busy !== null || !ai[channel].body.trim()}
                  onClick={editDraft}
                >
                  Edit this draft
                </button>
                {(
                  ['shorter', 'friendlier', ...(point ? (['mention'] as const) : [])] as Refine[]
                ).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`${chip} max-w-full`}
                    disabled={busy !== null}
                    onClick={() => void refine(kind)}
                  >
                    <span className="min-w-0 truncate">
                      {busy === kind
                        ? 'Rewriting…'
                        : kind === 'shorter'
                          ? 'Shorter'
                          : kind === 'friendlier'
                            ? 'Friendlier'
                            : `Mention ${point}`}
                    </span>
                  </button>
                ))}
                {previous[channel] ? (
                  <button
                    type="button"
                    className={chip}
                    disabled={busy !== null}
                    onClick={() =>
                      void run('undo', async () => {
                        const old = previous[channel]!;
                        const restored = await apiSend<{ version: string }>(api, 'POST', {
                          action: 'restore',
                          versionId: old.versionId,
                        });
                        setAi((now) => ({
                          ...now,
                          [channel]: { ...old, versionId: restored.version },
                        }));
                        setPrevious((now) => ({ ...now, [channel]: undefined }));
                      })
                    }
                  >
                    Undo rewrite
                  </button>
                ) : null}
              </div>
            ) : null}
            {state.reminder ? (
              <div className="mt-1">
                <p className="text-ink text-sm">
                  Shows in Today when due: {when(state.reminder.dueAt, state.reminder.timezone)} (
                  {state.reminder.timezone}) · {composerChannelLabels[state.reminder.channel]}
                </p>
                <p dir="auto" className="text-ink-2 mt-1 truncate text-sm">
                  {state.reminder.preview}
                </p>
                <button
                  type="button"
                  className={quiet}
                  disabled={busy !== null}
                  onClick={() =>
                    void run('unremind', async () => {
                      await apiSend(api, 'POST', { action: 'unremind' });
                      router.refresh();
                    })
                  }
                >
                  Cancel reminder
                </button>
              </div>
            ) : null}
            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <label className="min-w-0">
                <span className="sr-only">Date and time</span>
                <input
                  type="datetime-local"
                  value={due}
                  onChange={(e) => setDue(e.target.value)}
                  className="border-line text-ink min-h-11 w-full min-w-0 rounded-lg border bg-transparent px-2 text-base"
                />
              </label>
              <button
                type="button"
                className={chip}
                disabled={busy !== null || !body.trim() || Boolean(block)}
                onClick={() => void remind()}
              >
                {state.reminder ? 'Update' : 'Remind me'}
              </button>
            </div>
            <p className="text-ink-2 mt-2 text-sm">
              In the app only. Pins this {composerChannelLabels[channel]} message. {REMINDER_COPY}
            </p>{' '}
            {!closed ? (
              <button
                type="button"
                className={quiet}
                disabled={busy !== null}
                onClick={() => void outcome('marked_replied')}
              >
                Mark replied
              </button>
            ) : null}
            {state.history.length ? (
              <details>
                <summary>History</summary>
                <section aria-label="History">
                  <h2 className="text-ink-2 font-mono text-[11px] tracking-wide uppercase">
                    History
                  </h2>
                  <ul className="mt-1 grid gap-1">
                    {state.history.map((item, i) => (
                      <li key={i} className="text-ink text-sm">
                        {historyLabel[item.kind]}
                        {item.channel ? ` · ${composerChannelLabels[item.channel]}` : ''} ·{' '}
                        {when(item.at)}
                      </li>
                    ))}
                  </ul>
                </section>
              </details>
            ) : null}
          </details>
        </div>
      )}

      <dialog
        ref={sheet}
        aria-labelledby="channel-title"
        className="bg-surface text-ink m-0 mt-auto w-full max-w-none rounded-t-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] backdrop:bg-black/60"
      >
        <div className="flex items-center justify-between">
          <h2 id="channel-title" className="text-lg font-semibold">
            Reach <bdi dir="auto">{them}</bdi> by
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
        <div role="radiogroup" aria-label="Channel" className="mt-3 grid gap-2">
          {composerChannels.map((c) => (
            <label
              key={c}
              className="border-line has-[:checked]:border-ink flex min-h-14 items-center gap-3 rounded-xl border px-4 py-2"
            >
              <input
                type="radio"
                name="composer-channel"
                className="accent-ink"
                checked={c === channel}
                onChange={() => {
                  switchChannel(c);
                  sheet.current?.close();
                }}
              />
              <span>
                <span className="block font-semibold">{composerChannelLabels[c]}</span>
                {contacts[c] ? null : (
                  <span className="text-ink-2 block text-sm">No detail yet</span>
                )}
              </span>
            </label>
          ))}
        </div>
      </dialog>
    </section>
  );
}
