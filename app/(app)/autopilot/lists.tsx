import Link from 'next/link';
import type { BatchItem } from '@/lib/autopilot/batch';
import { BatchReview } from './batch-review';
import { LIMIT_LINE, needCopy, whenLabel } from '@/lib/autopilot/copy';
import { tabHref } from '@/lib/domain/lead-tabs';
import type { AutopilotView, NeedItem, Results, SendItem, SentItem } from '@/lib/autopilot/view';
import signal from '../signal.module.css';
import {
  CheckingRefresh,
  MessageActions,
  NeedButton,
  QuietAction,
  SendAllNow,
} from './send-actions';

export const resultLine = ({ sent, replied, booked }: Results) =>
  [`Sent ${sent}`, `${replied} replied`, `${booked} booked`].join(' · ');

/** "6 go out at 9:00". One line for the soonest time; later ones are on the list. */
export function goingOut(upcoming: SendItem[], now: number, timeZone: string): string {
  const next = upcoming.find((item) => !item.checking);
  if (!next) return upcoming.length ? 'Checking' : 'Nothing waiting to go';
  if (next.sendNow) return 'Going out now';
  const together = upcoming.filter((item) => !item.checking && item.dueAt === next.dueAt).length;
  return `${together} ${together === 1 ? 'goes' : 'go'} out ${whenLabel(Math.max(next.dueAt!, now), now, timeZone)}`;
}

/** Everyone waiting on the same signed-out mailbox is one thing to do, not fifty. */
export function foldMailbox(needs: NeedItem[]): { items: NeedItem[]; mailbox: number } {
  return {
    items: needs.filter((need) => need.reason !== 'mailbox'),
    mailbox: needs.filter((need) => need.reason === 'mailbox').length,
  };
}

const target = ({
  sessionId,
  kind,
  version,
}: Pick<SendItem, 'sessionId' | 'kind' | 'version'>) => ({ sessionId, kind, version });

export function AutopilotLists({
  view,
  sent = [],
  now,
  timeZone,
  batch = [],
}: {
  view: AutopilotView;
  sent?: SentItem[];
  batch?: BatchItem[];
  now: number;
  timeZone: string;
}) {
  const included = new Set(batch.map(({ sessionId }) => sessionId));
  const { items, mailbox } = foldMailbox(
    view.needs.filter(({ sessionId, kind }) => kind !== 'first' || !included.has(sessionId)),
  );
  const sendNowTargets = view.upcoming
    .filter((item) => item.kind === 'first' && !item.sendNow && !item.sending && !item.checking)
    .map(({ sessionId, version }) => ({ sessionId, version }));
  return (
    <>
      {view.upcoming.some(({ limitDeferred }) => limitDeferred) && <p>{LIMIT_LINE}</p>}
      <BatchReview items={batch} />
      {view.upcoming.some(({ checking }) => checking) && <CheckingRefresh />}
      {items.length || mailbox ? (
        <section className={signal.workList} aria-labelledby="needs-you">
          <h2 id="needs-you" className={signal.label}>
            Needs you
          </h2>
          <ul>
            {mailbox ? (
              <li className={`${signal.workRow} px-3.5`}>
                <span>
                  Your mailbox is signed out
                  <small>{mailbox} waiting</small>
                </span>
                <Link href="/settings/follow-up" className={signal.roundPill}>
                  Reconnect
                </Link>
              </li>
            ) : null}
            {items.map((need) => {
              const copy = needCopy(need.reason, need.sessionId, need.email, need.manualChannel);
              const readable = ['needs_approval', 'reply_unknown'].includes(need.reason);
              return (
                <li key={`${need.sessionId}-${need.kind}`} className="px-3.5 py-1">
                  <div className={signal.workRow}>
                    <span>
                      <Link href={tabHref(need.sessionId, 'follow')}>
                        <bdi>{need.name}</bdi>
                      </Link>
                      <small>{copy.text}</small>
                      {need.email &&
                      [
                        'unconfirmed_address',
                        'needs_approval',
                        'unknown_address',
                        'doubtful_name',
                        'check_email',
                      ].includes(need.reason) ? (
                        <small className="break-all">
                          <bdi>{need.email}</bdi>
                        </small>
                      ) : null}
                    </span>
                    <NeedButton target={target(need)} copy={copy} />
                  </div>
                  {readable && need.body ? (
                    <details open={need.reason === 'needs_approval'}>
                      <summary className="text-ink-3 min-h-11 cursor-pointer py-3 text-[13px]">
                        Message
                      </summary>
                      <div className="grid gap-2 pb-3 text-[14px]">
                        <MessageActions
                          target={target(need)}
                          subject={need.subject}
                          body={need.body}
                        />
                      </div>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <section className={signal.workList} aria-labelledby="going-out">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="going-out" className={signal.label}>
            Going out
          </h2>
          <SendAllNow rows={sendNowTargets} />
        </div>
        {view.upcoming.length ? (
          <ul>
            {view.upcoming.map((item) => (
              <li key={`${item.sessionId}-${item.kind}`}>
                {item.checking ? (
                  <div className={`${signal.workRow} px-3.5`}>
                    <span>
                      <Link href={tabHref(item.sessionId, 'follow')}>
                        <bdi>{item.name}</bdi>
                      </Link>
                      <small>Checking</small>
                    </span>
                  </div>
                ) : (
                  <details className="px-3.5">
                    <summary className={`${signal.workRow} cursor-pointer list-none`}>
                      <span>
                        <bdi>{item.name}</bdi>
                        <small>
                          {item.kind === 'nudge' ? 'Reminder ' : ''}
                          {item.sending
                            ? 'Sending'
                            : item.sendNow
                              ? 'Going out now'
                              : whenLabel(Math.max(item.dueAt!, now), now, timeZone)}
                        </small>
                      </span>
                      <span className={signal.workEnd} style={{ flex: 'none' }}>
                        Open
                      </span>
                    </summary>
                    {!item.sending && (
                      <div className="grid gap-2 pb-3 text-[14px]">
                        <MessageActions
                          target={target(item)}
                          subject={item.subject}
                          body={item.body}
                          sendNow={!item.sendNow}
                        />
                      </div>
                    )}
                  </details>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className={signal.emptyWork}>Nothing waiting to go.</p>
        )}
      </section>
      {sent.length ? (
        <section className={signal.workList} aria-labelledby="autopilot-sent">
          <h2 id="autopilot-sent" className={signal.label}>
            Sent
          </h2>
          <ul>
            {sent.map((item) => (
              <li key={`${item.sessionId}-${item.kind}`}>
                {item.bounced ? (
                  <div className={`${signal.workRow} px-3.5`}>
                    <span>
                      <Link href={tabHref(item.sessionId, 'follow')}>
                        <bdi>{item.name}</bdi>
                      </Link>
                      <small>Bounced</small>
                    </span>
                  </div>
                ) : (
                  <details className="px-3.5">
                    <summary className={`${signal.workRow} cursor-pointer list-none`}>
                      <span>
                        <bdi>{item.name}</bdi>
                        <small>{whenLabel(item.sentAt, now, timeZone)}</small>
                      </span>
                      <span className={signal.workEnd} style={{ flex: 'none' }}>
                        Open
                      </span>
                    </summary>
                    <div className="flex flex-wrap gap-2 pb-3">
                      <Link href={tabHref(item.sessionId, 'follow')} className={signal.roundPill}>
                        See them
                      </Link>
                      <QuietAction target={target(item)} action="bounced" label="It bounced" />
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
