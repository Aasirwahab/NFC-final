import s from './session.module.css';
import signal from '../../../signal.module.css';
import { filledSteps, stepCaption, type ProgressStep } from '@/lib/rep/lead-progress';
import { requestAskLabels } from '@/lib/rep/board';
import {
  bestTimeLabels,
  type BestTime,
  type RequestChannel,
} from '@/lib/domain/prospect-requests-view';

/**
 * The top of Follow up: who and where they met, the open ask, and how far the deal has come.
 * Names and company use dir="auto", so an Arabic name reads right-to-left inside the English app.
 */
export function LeadSummary({
  company,
  eventName,
  bestTime,
  ask,
  steps,
  now,
  timeZone,
}: {
  company: string | null;
  eventName: string | null;
  /** `when` is the dated text from the Today board's own formatter. */
  bestTime?: BestTime | null;
  ask: { channel: RequestChannel; at: string; when: string } | null;
  steps: ProgressStep[];
  now: Date;
  timeZone: string;
}) {
  const filled = filledSteps(steps);
  return (
    <>
      {company ? (
        <p className="text-ink-2 truncate text-sm">
          <bdi dir="auto">{company}</bdi>
        </p>
      ) : null}
      {eventName ? (
        <p className={`${signal.label} truncate`}>
          <bdi dir="auto">{eventName}</bdi>
        </p>
      ) : null}
      {ask ? (
        <p className={`${signal.label} ${signal.requestAsk} ${signal.askPill}`}>
          <span className={`${signal.queueDot} ${signal.askDot}`} aria-hidden="true" />
          {ask.channel === 'call' ? 'Asked to call' : requestAskLabels[ask.channel]}{' '}
          <span className={signal.nowrap}>
            {'· '}
            <time dateTime={ask.at}>{ask.when}</time>
            {bestTime && <> · {bestTimeLabels[bestTime]}</>}
          </span>
        </p>
      ) : null}
      <ol className={s.progress} aria-label="Progress">
        {steps.map((step, index) => (
          <li key={step.key} data-filled={index < filled}>
            <span className={s.label}>{step.label}</span>
            <span className={s.label}>
              {step.reached ? '' : <span className="sr-only">Not yet </span>}
              {stepCaption(step, now, timeZone)}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
