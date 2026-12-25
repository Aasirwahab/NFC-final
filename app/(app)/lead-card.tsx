import { tabHref } from '@/lib/domain/lead-tabs';
import Link from 'next/link';
import {
  Bell,
  Search,
  Pencil,
  Lock,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
  User,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import type { ReactNode } from 'react';
import { LeadContactActions } from './lead-contact-actions';
import { printedCode } from '@/lib/cards/issue-batch';
import type { BoardSession } from '@/lib/db/rep';
import {
  boardBookingStart,
  boardLeadState,
  leadGroup,
  leadStatus,
  leadSubtitle,
  leadTitle,
  relativeTime,
  requestAskChannels,
  askActionLabel,
  type LeadGroup,
  type LeadState,
} from '@/lib/rep/board';
import { bestTimeLabels } from '@/lib/domain/prospect-requests-view';
import { phoneHref } from '@/lib/landing/contact-links';
import { askedCallLines } from '@/lib/rep/call-ask';
import styles from './signal.module.css';

const graphemes = new Intl.Segmenter();

export function Avatar({ initials, className }: { initials: string; className?: string }) {
  return (
    <span className={`${styles.avatar} ${className ?? ''}`} aria-hidden="true">
      {initials || <User size={20} />}
    </span>
  );
}

export function initialsOf(name: string | null | undefined): string {
  return (
    name
      ?.trim()
      .split(/\s+/u)
      .slice(0, 2)
      .map((word) => {
        const [first] = graphemes.segment(word);
        return first?.segment;
      })
      .join('')
      .toLocaleUpperCase() ?? ''
  );
}

export type LeadContext = {
  eventNames: Map<string, string>;
  timezone: string;
  formatTimestamp: (timestamp: number) => string;
  reviewBeforeLive: boolean;
  phoneOff: boolean;
  now: Date;
};

/** One board session as the rows the lists need: its group, sort keys, search text and card. */
export function buildLead(session: BoardSession, ctx: LeadContext) {
  const nowMs = ctx.now.getTime();
  const state = boardLeadState(session, ctx.reviewBeforeLive);
  const event = ctx.eventNames.get(session.event_id);
  const name = leadTitle(session);
  const group: LeadGroup | null = leadGroup(state, Boolean(session.openRequest), {
    cardFree: !session.cards,
  });
  // An open ask shows in Reply now whatever the group: a booked lead can still ask for you.
  const ask = session.openRequest;
  const askedAt = Date.parse(ask?.created_at ?? '');
  const askTimestamp = Number.isFinite(askedAt) ? askedAt : undefined;
  const bookedAt = state.booked ? boardBookingStart(session.bookings, nowMs) : Infinity;
  const cardProps = {
    session,
    name,
    state,
    now: ctx.now,
    event,
    ask,
    phoneOff: ctx.phoneOff,
    askTime: askTimestamp === undefined ? undefined : ctx.formatTimestamp(askTimestamp),
    bookingTime: Number.isFinite(bookedAt) ? ctx.formatTimestamp(bookedAt) : undefined,
  };
  return {
    id: session.id,
    eventId: session.event_id,
    group,
    asked: Boolean(ask),
    opened: Boolean(session.first_viewed_at),
    name,
    state,
    company: leadSubtitle(session, ctx.now, event),
    initials: initialsOf(session.prospect_name),
    status: leadStatus(state, !session.cards),
    askedAt: askTimestamp ?? Infinity,
    registeredAt: Date.parse(session.registered_at),
    booked: state.booked,
    bookedAt,
    bookingTime: Number.isFinite(bookedAt) ? ctx.formatTimestamp(bookedAt) : null,
    cardFree: !session.cards,
    searchText: [
      name,
      session.prospect_company,
      session.custom_problems,
      session.memorable_info,
      ...session.problems,
      event,
      session.cards && printedCode(session.cards.code),
    ]
      .filter(Boolean)
      .join(' '),
    cardProps,
  };
}

const askIcons: Record<RequestChannel, ComponentType<{ size?: number }>> = {
  call: Phone,
  whatsapp: MessageCircle,
  email: Mail,
  text: MessageSquare,
  // lucide dropped its brand icons: a plain "in" mark for LinkedIn.
  linkedin: LinkedInMark,
};

function LinkedInMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4.5 9h3v10.5h-3zM6 4.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM10 9h2.9v1.4c.5-.9 1.6-1.7 3.2-1.7 3 0 3.9 1.9 3.9 4.6v6.2h-3v-5.5c0-1.3-.1-2.6-1.7-2.6s-1.8 1.2-1.8 2.5v5.6h-3z" />
    </svg>
  );
}

export function needsLeadAction(status: string) {
  return status === 'Review note' || status === 'Check draft' ? 'Review' : 'Add notes';
}

export function LeadCard({
  session,
  name,
  state,
  event,
  now,
  ask,
  askTime,
  phoneOff,
  bookingTime,
  variant = 'full',
  hero,
  extra,
}: {
  session: BoardSession;
  name: string;
  state: LeadState;
  event?: string;
  now: Date;
  ask: BoardSession['openRequest'];
  askTime?: string;
  phoneOff?: boolean;
  bookingTime?: string;
  variant?: 'full' | 'reply' | 'needs';
  extra?: ReactNode;
  hero?: {
    reason: ReactNode;
    name?: string;
    action?: { href: string; label: string; accessibleLabel?: string };
    extra?: ReactNode;
  };
}) {
  const initials = initialsOf(session.prospect_name);
  const subtitle = leadSubtitle(session, now, event);
  const status = leadStatus(state, !session.cards);
  const open = `/sessions/${session.id}/edit`;
  const first = session.prospect_name?.trim().split(/\s+/)[0];
  const age = (
    <time dateTime={session.registered_at}>{relativeTime(session.registered_at, now)}</time>
  );
  const note = session.memorable_info?.trim();
  // The private note is shown to the rep only: the lock marks it.
  const noteLine = note ? (
    <p className={styles.privateNote}>
      <Lock size={16} aria-hidden="true" />
      <span className="wrap-anywhere">{note}</span>
    </p>
  ) : null;
  const askLine = ask ? (
    <p className={`${styles.label} ${styles.requestAsk}`}>
      <span className={`${styles.queueDot} ${styles.askDot}`} aria-hidden="true" />
      {requestAskChannels[ask.channel]}{' '}
      <span className={styles.nowrap}>
        {'· '}
        {askTime ? (
          <time dateTime={ask.created_at}>
            {variant === 'reply' || hero ? askTime.replace(/^Today /, '') : askTime}
          </time>
        ) : (
          'Unknown time'
        )}
      </span>
    </p>
  ) : null;
  const callLines =
    ask?.channel === 'call'
      ? askedCallLines({
          bestTime: ask.best_time ? bestTimeLabels[ask.best_time] : null,
          phoneOff: Boolean(phoneOff),
          first: first || 'They',
        }).map((line) => (
          <p key={line} className={styles.label}>
            {line}
          </p>
        ))
      : null;
  const AskIcon = ask ? askIcons[ask.channel] : null;
  const askAction = ask
    ? { href: open, label: askActionLabel(ask.channel, first || 'them') }
    : null;
  const needsAction = { href: open, label: needsLeadAction(status) };
  const askButton =
    askAction && AskIcon ? (
      <Link className={styles.reply} href={askAction.href}>
        <AskIcon size={20} aria-hidden="true" />
        <bdi>{askAction.label}</bdi>
      </Link>
    ) : null;

  if (hero) {
    const action = hero.action ?? askAction ?? needsAction;
    const call = phoneOff
      ? null
      : (phoneHref(session.prospect_phone) ?? phoneHref(session.prospect_submitted_phone));
    const company = session.prospect_company?.trim();
    const heroName = hero.name ?? name;
    const problem =
      session.problems.find((value) => value.trim())?.trim() || session.custom_problems?.trim();
    const ActionIcon =
      AskIcon ??
      (action.href.includes('&reminder=')
        ? Bell
        : action.label === 'Search LinkedIn'
          ? Search
          : Pencil);
    return (
      <article className={styles.nextUp} aria-labelledby="today-next-up">
        <h2 id="today-next-up" className={styles.label}>
          <span className={styles.queueDot} aria-hidden="true" /> Next up
        </h2>
        <Link className={styles.nextUpPerson} href={open}>
          <h3>
            <bdi>{heroName}</bdi>
          </h3>
          {company || subtitle ? (
            <p className={styles.nextUpCompany}>
              <bdi>{company || subtitle}</bdi>
            </p>
          ) : null}
        </Link>
        <p className={styles.nextUpReason}>
          {ask
            ? ask.channel === 'call'
              ? 'Asked for a call'
              : `Asked for ${{ email: 'an email', text: 'a text', whatsapp: 'WhatsApp', linkedin: 'LinkedIn' }[ask.channel]}`
            : hero.reason}
        </p>
        {state.booked ? (
          <p className={styles.label}>Meeting · {bookingTime ?? 'Time not set'}</p>
        ) : null}
        <div className={styles.nextUpActions}>
          <Link
            className={styles.nextUpPrimary}
            href={action.href}
            aria-label={hero.action?.accessibleLabel}
          >
            <ActionIcon size={20} aria-hidden="true" />
            <bdi>{action.label}</bdi>
          </Link>
          {call ? (
            <a href={call} className={styles.nextUpCall} aria-label={`Call ${name}`}>
              <Phone size={20} aria-hidden="true" />
            </a>
          ) : null}
        </div>
        {ask || (problem && problem !== subtitle) ? (
          <details className={styles.nextUpDetails}>
            <summary>Details</summary>
            {askLine}
            {callLines}
            {problem && problem !== subtitle ? (
              <p>
                <bdi>{problem}</bdi>
              </p>
            ) : null}
            {ask ? noteLine : null}
          </details>
        ) : null}
        {hero.extra}
      </article>
    );
  }

  const title = (
    <>
      <h3 className="font-semibold wrap-anywhere">
        <Link className={styles.openLead} href={open}>
          <bdi>{name}</bdi>
        </Link>
      </h3>
      {subtitle ? (
        <p className="wrap-anywhere">
          <bdi>{subtitle}</bdi>
        </p>
      ) : null}
    </>
  );

  if (variant === 'reply') {
    return (
      <article className={`${styles.tile} ${styles.lead} ${styles.replyRow}`}>
        <div className={styles.todayIdentity}>
          <Link href={open}>
            <strong>
              <bdi>{name}</bdi>
            </strong>
            {session.prospect_company?.trim() ? (
              <span>
                <bdi>{session.prospect_company.trim()}</bdi>
              </span>
            ) : null}
          </Link>
        </div>
        <Link
          className={styles.todayRowAction}
          href={askAction?.href ?? tabHref(session.id, 'follow')}
          aria-label={askAction?.label}
        >
          Reply
        </Link>
        {ask ? (
          <details className={styles.todayRowDetails}>
            <summary>Details</summary>
            {askLine}
            {callLines}
            {state.booked && bookingTime ? (
              <p className={styles.label}>Meeting · {bookingTime}</p>
            ) : null}
            {noteLine}
          </details>
        ) : null}
        {extra ? <div className={styles.todayRowExtras}>{extra}</div> : null}
      </article>
    );
  }

  if (variant === 'needs') {
    return (
      <article className={styles.todayRow}>
        <div className={styles.todayIdentity}>
          <Link href={open}>
            <strong>
              <bdi>{name}</bdi>
            </strong>
            {session.prospect_company?.trim() ? (
              <span>
                <bdi>{session.prospect_company.trim()}</bdi>
              </span>
            ) : null}
          </Link>
        </div>
        <Link className={styles.todayRowAction} href={needsAction.href}>
          {needsAction.label}
        </Link>
        {extra ? <div className={styles.todayRowExtras}>{extra}</div> : null}
      </article>
    );
  }

  // With an ask, the event and age sit on one line below the ask; otherwise the age follows the
  // event on the same line, in its usual place.
  const eventLine = (
    <p className={styles.label}>
      {event ? (
        <>
          <bdi className={styles.leadEvent}>{event}</bdi> ·{' '}
        </>
      ) : null}
      {age}
    </p>
  );

  return (
    <article className={`${styles.tile} ${styles.lead}`}>
      <div className={styles.leadTop}>
        <Avatar initials={initials} />
        <div className="min-w-0">
          {title}
          {ask ? null : eventLine}
          {ask ? (
            <>
              {askLine}
              {callLines}
            </>
          ) : status === 'Booked' && bookingTime ? (
            <p className={`${styles.label} ${styles.requestAsk}`}>Meeting · {bookingTime}</p>
          ) : null}
          {ask ? eventLine : null}
        </div>
        {!ask ? (
          <span className={styles.status} data-status={status}>
            {status}
          </span>
        ) : null}
      </div>
      {noteLine}
      {session.problems?.length ? (
        <ul className={styles.problems} aria-label="Problems">
          {session.problems.map((problem, index) => (
            <li key={`${index}-${problem}`}>{problem}</li>
          ))}
        </ul>
      ) : null}
      {askButton ? <div className="mt-3">{askButton}</div> : null}
      <LeadContactActions
        name={name}
        phone={session.prospect_phone}
        email={session.prospect_email}
        submittedPhone={session.prospect_submitted_phone}
        submittedEmail={session.prospect_submitted_email}
      />
    </article>
  );
}
