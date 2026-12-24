'use client';

import { ShareDetails } from './share-details';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiGet, apiSend } from '@/lib/http/client';
import { pollRequests } from '@/lib/browser/request-poll';
import {
  bestTimeLabels,
  channelField,
  channelLabels,
  looksLikeRequestContact,
  REQUEST_CONSENT_VERSION,
  requestConsent,
  type BestTime,
  type RequestChannel,
  type RequestKind,
} from '@/lib/domain/prospect-requests-view';
import { Check } from 'lucide-react';
import { replyLabel } from '@/lib/landing/cta';
import styles from '@/components/prospect-request.module.css';
import pageStyles from '@/app/ui-slice.module.css';
import page from './their-page.module.css';
import { StickyAction } from './sticky-action';

type RequestStatus = {
  request: {
    id: string;
    kind: RequestKind;
    channel: RequestChannel;
    best_time: BestTime | null;
    status: 'open' | 'withdrawn' | 'done';
  } | null;
};

export function ProspectRequest({
  code,
  first,
  channels,
  canAsk = true,
  primary = false,
}: {
  code: string;
  first: string;
  /** The ways this rep follows up, in their order (max 3). Empty: no request can be made. */
  channels: RequestChannel[];
  /** False once the conversation is closed (e.g. a booking): new requests would be refused. */
  canAsk?: boolean;
  /** The page's one main action: it docks. Otherwise it sits quietly in its row. */
  primary?: boolean;
}) {
  const [request, setRequest] = useState<RequestStatus['request']>(null);
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<RequestChannel>(
    (channels.includes('email')
      ? 'email'
      : channels.includes('whatsapp')
        ? 'whatsapp'
        : channels[0]) ?? 'email',
  );
  const kind: RequestKind = channel === 'call' ? 'call' : 'details';
  // Keep only what this visitor entered in this dialog. Never use a rep's private record.
  const [fields, setFields] = useState<Record<string, string>>({});
  const field = channelField[channel].label;
  const contact = fields[field] ?? '';
  const [consent, setConsent] = useState(false);
  const [bestTime, setBestTime] = useState<BestTime | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [separate, setSeparate] = useState<'done' | 'details' | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = request?.status === 'open' ? request : null;
  const pendingId = pending?.id;
  const askButton = useRef<HTMLButtonElement>(null);
  const withdrawButton = useRef<HTMLButtonElement>(null);
  const receiptTitle = useRef<HTMLHeadingElement>(null);
  const withdrawn = useRef(false);
  const path = `/api/landing/${encodeURIComponent(code)}/answers/request`;

  useEffect(() => {
    if (open || busy) return;
    function updateRequest({ request: next }: RequestStatus) {
      if (next?.status !== 'open' || next.id !== pendingId) setError('');
      setRequest(next);
    }
    if (pendingId) return pollRequests<RequestStatus>(path, updateRequest);
    // shortcut: always reads, even with no proof flag. Proofs issued before v0.3 have no readable
    // flag, and skipping would hide a real ask from its own prospect. prospect_answers proofs can
    // authorise this read and last 365 days (lib/landing/cookies.ts), so only skip again with
    // hasProspectProof once every pre-v0.3 proof has expired, and keep Phone Cards always reading.
    let active = true;
    void apiGet<RequestStatus>(path)
      .then((state) => {
        if (active) updateRequest(state);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [path, open, busy, pendingId]);

  useEffect(() => {
    const sheet = dialog.current;
    if (open && sheet && !sheet.open) sheet.showModal();
    if (!open && sheet?.open) {
      sheet.close();
      if (!withdrawn.current) (pendingId ? withdrawButton : askButton).current?.focus();
    }
    if (open && pendingId) receiptTitle.current?.focus();
    if (withdrawn.current) {
      withdrawn.current = false;
      askButton.current?.focus();
    }
  }, [open, pendingId]);

  function show() {
    setChannel(
      (channels.includes('email')
        ? 'email'
        : channels.includes('whatsapp')
          ? 'whatsapp'
          : channels[0]) ?? 'email',
    );
    setFields({});
    setConsent(false);
    setError('');
    setBestTime(null);
    setOpen(true);
  }

  async function submit() {
    if (!looksLikeRequestContact(channel, contact)) {
      setError(`Please enter your ${channelField[channel].sent}.`);
      return;
    }
    if (!consent) {
      setError('Please agree before sending your request.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const status = await apiSend<RequestStatus & { separate?: boolean }>(path, 'POST', {
        kind,
        channel,
        contact,
        bestTime,
        consent,
        consentVersion: REQUEST_CONSENT_VERSION,
      });
      if (status.separate) {
        setSeparate('done');
        return;
      }
      setRequest(status.request);
    } catch (caught) {
      if (caught instanceof ApiError && caught.message === 'details_needed') {
        setSeparate('details');
        return;
      }
      setError(
        caught instanceof ApiError && caught.status === 409
          ? caught.message === 'consent_changed'
            ? 'This page has been updated. Please reload it and try again.'
            : caught.message === 'request_closed'
              ? 'This contact is closed to new requests.'
              : 'There may already be a request for this page. Close this and check again.'
          : caught instanceof ApiError && caught.status === 429
            ? 'Too many attempts. Please try again later.'
            : caught instanceof ApiError && caught.message === 'channel_not_offered'
              ? 'That way of reaching you is not offered any more. Close this and choose again.'
              : caught instanceof ApiError && caught.status === 400
                ? channel === 'email'
                  ? 'Please check your email address and try again.'
                  : channel === 'linkedin'
                    ? 'Please check your LinkedIn link. It should look like linkedin.com/in/your-name.'
                    : 'Please check your phone number and include + and the country code.'
                : 'Could not save just now. Please try again in a moment.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function withdraw() {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      const status = await apiSend<RequestStatus>(path, 'DELETE', { requestId: pending.id });
      withdrawn.current = true;
      setRequest(status.request);
      setOpen(false);
    } catch {
      setError('Could not withdraw just now. Please try again in a moment.');
    } finally {
      setBusy(false);
    }
  }
  if (separate === 'done') return <p role="status">Your request went to {first}.</p>;
  if (separate === 'details')
    return (
      <ShareDetails
        separate
        code={code}
        first={first}
        start={
          channel === 'linkedin'
            ? { kind: 'phone', contact: '', note: contact }
            : { kind: 'phone', contact }
        }
      />
    );
  // Closed conversations can still have a request to withdraw. Keep the
  // proof-scoped read above, without mounting an empty dock or a new form.
  const receipt = (
    <>
      {request?.status === 'withdrawn' ? (
        <p className="text-ink-2 mt-2 text-sm" role="status">
          Your request was withdrawn.
        </p>
      ) : null}
      {request?.status === 'done' ? (
        <p className="text-ink-2 mt-2 text-sm" role="status">
          {first} marked your request complete.
        </p>
      ) : null}
    </>
  );
  if (!canAsk && !pending) return receipt;
  const bar = (
    <div className={pageStyles.prospectBar}>
      {pending ? (
        <div className={styles.sentStrip}>
          <p role="status">
            <Check size={16} aria-hidden="true" />
            <span>Request sent · {channelLabels[pending.channel]}</span>
          </p>
          <button
            ref={withdrawButton}
            type="button"
            disabled={busy}
            onClick={() => void withdraw()}
          >
            Withdraw
          </button>
        </div>
      ) : canAsk && channels.length > 0 ? (
        <button
          ref={askButton}
          id="page-action-reply"
          type="button"
          aria-haspopup="dialog"
          className={primary ? pageStyles.primaryAction : styles.askAction}
          onClick={show}
        >
          {replyLabel(first)}
        </button>
      ) : null}
      {error && !open ? (
        <p className="text-crit mt-2 text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
  return (
    <>
      {receipt}
      {primary ? <StickyAction>{bar}</StickyAction> : bar}
      <dialog
        ref={dialog}
        className={styles.sheet}
        aria-labelledby="request-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) setOpen(false);
        }}
        onClose={() => setOpen(false)}
      >
        <div className={styles.rqHead}>
          <div className={styles.rqGrip} aria-hidden="true" />
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={styles.rqKicker} aria-hidden="true">
                <span className={styles.rqDot} />
                Follow-up
              </p>
              <h2 id="request-title" ref={receiptTitle} tabIndex={-1} className={styles.rqTitle}>
                {pending ? `Request sent to ${first}` : `How should ${first} reach you?`}
              </h2>
            </div>
            <button
              type="button"
              className={`${styles.rqLink} shrink-0`}
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Close
            </button>
          </div>
        </div>
        <div className={styles.rqBody}>
          {pending ? (
            <>
              <p className="mt-4">
                {pending.channel === 'call'
                  ? `We’ve asked ${first} to call you.`
                  : pending.channel === 'linkedin' || pending.channel === 'whatsapp'
                    ? `We’ve asked ${first} to message you on ${channelLabels[pending.channel]}.`
                    : `We’ve asked ${first} to contact you by ${channelLabels[pending.channel]}.`}
              </p>
              <p className="mt-2 text-sm">
                Only your choice and your {channelField[pending.channel].sent}
                {pending.best_time
                  ? `, and your best time (${bestTimeLabels[pending.best_time]})`
                  : ''}
                {' were sent.'}
              </p>
              {error ? (
                <p className="text-crit mt-2 text-sm" role="alert">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                className={styles.rqSubmit}
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Done
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void withdraw()}
                className={styles.rqLink}
              >
                Withdraw my request
              </button>
            </>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <fieldset disabled={busy} className="mt-4">
                <legend className="sr-only">How should {first} reach you?</legend>
                <div className={styles.rqChoices}>
                  {channels.map((option) => (
                    <button
                      type="button"
                      key={option}
                      aria-pressed={channel === option}
                      className={styles.rqChoice}
                      onClick={() => {
                        setChannel(option);
                        setError('');
                        if (option !== channel) setConsent(false);
                      }}
                    >
                      {channelLabels[option]}
                    </button>
                  ))}
                </div>
                <label htmlFor="request-contact" className={`${styles.rqLabel} mt-4 block`}>
                  {channelField[channel].label}
                </label>
                <input
                  id="request-contact"
                  className={`${styles.rqInput} ${page.field}`}
                  type={channel === 'email' ? 'email' : channel === 'linkedin' ? 'text' : 'tel'}
                  inputMode={channel === 'linkedin' ? 'url' : undefined}
                  autoComplete={
                    channel === 'email' ? 'email' : channel === 'linkedin' ? 'off' : 'tel'
                  }
                  placeholder={
                    channel === 'email'
                      ? undefined
                      : channel === 'linkedin'
                        ? 'linkedin.com/in/your-name'
                        : '+ Country code and number'
                  }
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  maxLength={254}
                  value={contact}
                  onChange={(event) => {
                    setFields({ ...fields, [field]: event.target.value });
                  }}
                  aria-describedby={
                    channelField[channel].hint ? 'request-hint request-consent' : 'request-consent'
                  }
                />
                {channelField[channel].hint ? (
                  <p id="request-hint" className="mt-2 text-sm">
                    {channelField[channel].hint}
                  </p>
                ) : null}
              </fieldset>
              <fieldset disabled={busy} className="mt-4">
                <legend className={styles.rqLabel}>
                  Best time <span className={styles.rqHint}>(optional)</span>
                </legend>
                <div className={styles.rqChips}>
                  {(Object.keys(bestTimeLabels) as BestTime[]).map((time) => (
                    <button
                      type="button"
                      key={time}
                      className={styles.rqChip}
                      aria-pressed={bestTime === time}
                      onClick={() => setBestTime(bestTime === time ? null : time)}
                    >
                      {bestTimeLabels[time]}
                    </button>
                  ))}
                </div>
              </fieldset>
              {error ? (
                <p className="text-crit mt-2 text-sm" role="alert">
                  {error}
                </p>
              ) : null}
              <label className={styles.rqConsent} id="request-consent">
                <input
                  type="checkbox"
                  required
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                />{' '}
                {requestConsent(first, channel)}
              </label>
              <button type="submit" className={styles.rqSubmit} disabled={busy}>
                <span className={styles.rqSubmitDot} aria-hidden="true" />
                {busy ? 'Saving…' : 'Send my request'}
              </button>
            </form>
          )}
        </div>
      </dialog>
    </>
  );
}
