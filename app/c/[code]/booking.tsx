'use client';

import { useEffect, useRef } from 'react';
import styles from '@/app/ui-slice.module.css';
import page from './their-page.module.css';
import Cal, { getCalApi } from '@calcom/embed-react';
import { useRouter } from 'next/navigation';
import { Video } from 'lucide-react';
import { SESSION_METADATA_KEY, type BookingLink } from '@/lib/booking/link';
import { apiSend } from '@/lib/http/client';
import { scheduleBookingRefresh } from '@/lib/booking/refresh';
import { useCtaChain } from './cta-chain';
import { BOOK_MEETING_LABEL } from '@/lib/landing/cta';

/**
 * The booking calendar on the prospect page (spec §19.1).
 *
 * The rep's own Cal.com event, embedded — the calendar is never rebuilt. The
 * session id travels as booking metadata, which Cal.com returns in the webhook,
 * so the booking links back to this prospect.
 *
 * Hidden behind a button, so the embed script never costs the page its
 * two-second budget (§16), and so opening it can be counted ("clicked Book").
 */
export function Booking({
  sessionId,
  prospectName,
  link,
  preview,
  first,
  booked,
}: {
  sessionId: string;
  prospectName: string | null;
  link: BookingLink | null;
  preview: boolean;
  /** The rep's first name, for the confirmation. */
  first: string;
  /** The server shows a booking for this prospect: no way to book another. */
  booked: boolean;
}) {
  // Opened by this button, or by the next step offered after saving the contact.
  const { bookRequests, closeBook } = useCtaChain();
  const open = bookRequests > 0;
  const calendar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) calendar.current?.scrollIntoView({ block: 'start' });
  }, [open, bookRequests]);

  // Once Cal.com confirms a booking, re-read the page: the server now knows it is booked,
  // so "You're booked in" replaces the form instead of the stale calendar.
  const router = useRouter();
  const bookedRef = useRef(booked);
  useEffect(() => {
    bookedRef.current = booked;
  }, [booked]);
  useEffect(() => {
    if (!open || preview || booked || link?.kind !== 'cal') return;
    let live = true;
    let cancel: (() => void) | undefined;
    void getCalApi()
      .then((cal) =>
        (cal as unknown as (...args: unknown[]) => void)('on', {
          action: 'bookingSuccessful',
          callback: () => {
            // The webhook can land after the embed's event: look a few times, then stop.
            if (live && !cancel)
              cancel = scheduleBookingRefresh(
                () => router.refresh(),
                () => bookedRef.current,
              );
          },
        }),
      )
      .catch(() => undefined);
    return () => {
      live = false;
      cancel?.();
    };
  }, [open, preview, booked, link?.kind, router]);

  if (preview && link && !booked) {
    return (
      <p className="text-ink-3 mt-3 text-[13px]">
        Their booking calendar opens here. It is off in your preview, so you cannot book yourself by
        mistake.
      </p>
    );
  }

  if (booked) {
    return (
      <p className="bg-ok-bg text-ok mt-4 rounded-lg px-3 py-2.5 text-sm font-medium" role="status">
        You&rsquo;re booked in with {first}.
      </p>
    );
  }

  // External providers open as a plain link (BookMeetingAction), never an embed.
  if (!open || link?.kind !== 'cal') return null;

  // parseBookingUrl limits the embed to Cal.com's cloud origins.
  return (
    <div ref={calendar} id="page-action-book" tabIndex={-1} className="mt-4 scroll-mt-4">
      <button
        type="button"
        className="min-h-11 text-sm underline"
        onClick={() => {
          closeBook();
          requestAnimationFrame(() =>
            document.getElementById('page-action-book')?.focus({ preventScroll: true }),
          );
        }}
      >
        Close calendar
      </button>
      <div className="border-line-soft -mx-2 h-[36rem] overflow-hidden rounded-lg border">
        <Cal
          calLink={link.calLink}
          config={{
            [`metadata[${SESSION_METADATA_KEY}]`]: sessionId,
            ...(prospectName ? { name: prospectName } : {}),
            layout: 'month_view',
          }}
          style={{ width: '100%', height: '100%', overflow: 'scroll' }}
        />
      </div>
    </div>
  );
}

export function BookMeetingAction({
  code,
  link,
  label = BOOK_MEETING_LABEL,
  variant = 'main',
}: {
  code: string;
  link: BookingLink;
  label?: string;
  /** quiet: outlined, when something else is the main action. row: a repeat lower down. */
  variant?: 'main' | 'quiet' | 'row';
}) {
  const { bookRequests, requestBook } = useCtaChain();
  // A count, not a gate: a failure here must never stop anyone booking.
  const count = () => apiSend(`/api/landing/${code}/booking-opened`, 'POST').catch(() => {});

  const className =
    variant === 'main' ? `${styles.primaryAction} ${styles.bookAction}` : page.quietButton;
  // One element per page carries the id the assistant and the rep's checks look for.
  const id = variant === 'row' ? undefined : 'page-action-book';

  if (link.kind === 'external') {
    return (
      // One grid item: the caption belongs to the button, so the bar's gap does not split them.
      <div>
        <a
          id={id}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => void count()}
          className={className}
        >
          <Video className="h-5 w-5" aria-hidden="true" />
          {label}
        </a>
        <p className="text-ink-3 mt-1 text-center text-[12px] wrap-anywhere">Opens {link.host}</p>
      </div>
    );
  }
  if (bookRequests > 0) return null;

  return (
    <button
      id={id}
      type="button"
      onClick={() => {
        requestBook();
        void count();
      }}
      className={className}
    >
      <Video className="h-5 w-5" aria-hidden="true" />
      {label}
    </button>
  );
}
