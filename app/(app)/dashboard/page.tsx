import { SharedDetailsList } from '@/components/shared-details';
import { getStaff } from '@/lib/auth/staff';
import { listUpcomingBookings } from '@/lib/db/bookings';
import { parseBookingUrl } from '@/lib/booking/link';
import { formatInZone } from '@/lib/booking/upcoming';
import { listCardLeads } from '@/lib/db/card-leads';
import { listProspectRequests } from '@/lib/db/requests';
import { listProspectRemovals } from '@/lib/db/removals';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import Link from 'next/link';
import { EmailAlertsNotice } from '@/components/email-alerts-notice';
import { FirstRunChecklist } from '@/components/first-run-checklist';
import { FollowupCard } from '@/components/followup-card';
import {
  getProfile,
  getSetupProgress,
  listEvents,
  listFollowups,
  listSessions,
} from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { firstLeadSteps } from '@/lib/rep/onboarding';
import { RestoreProspect } from './restore-prospect';
import { activeBoardEvent, boardDateContext, peopleHref } from '@/lib/rep/board';
import { dueFollowups, todayMode } from '@/lib/rep/today';
import { dueReminders } from '@/lib/followup/store';
import { env } from '@/lib/env';
import { DockActions } from '../dock-actions';
import { Today } from './today';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import signal from '../signal.module.css';

export const metadata = { title: 'Today' };
export const dynamic = 'force-dynamic';

export default async function DashboardPage({ searchParams }: PageProps<'/dashboard'>) {
  const rep = await requireRep();
  const { event } = await searchParams;
  // Event links used to scope this page; the event's people now live on People.
  const eventId = z.uuid().safeParse(event).data;
  if (eventId) redirect(peopleHref(eventId));

  const [events, profile] = await Promise.all([listEvents(rep.userId), getProfile(rep.userId)]);
  const now = new Date();
  const { today, timezone } = boardDateContext(now, profile?.timezone ?? 'UTC');
  const live = todayMode(events, today).mode === 'live';
  const panelEventId = event === 'all' ? undefined : activeBoardEvent(events, today)?.id;

  // Core reads throw (the error boundary handles them). The four optional panels
  // degrade on their own: a failure shows a notice in that panel, not a 500.
  const [sessions, allFollowups, requestsRead, sharedRead, bookingsRead, removalsRead] =
    await Promise.all([
      listSessions(rep.userId, { board: true }),
      listFollowups(rep.userId, panelEventId, env.FOLLOWUP_COMPOSER_ENABLED),
      panel('requests', () => listProspectRequests(rep.userId, undefined, panelEventId)),
      panel('card_leads', () => listCardLeads(rep.userId)),
      panel('bookings', async () => listUpcomingBookings(rep.userId, Boolean(await getStaff()))),
      panel('removals', () => listProspectRemovals(rep.userId)),
    ]);
  // v0.4 Remind me: in-app only, behind the composer's kill switch. A failed read shows nothing.
  const due = env.FOLLOWUP_COMPOSER_ENABLED
    ? dueFollowups(await dueReminders(rep.userId, now).catch(() => []), sessions, now.getTime())
    : [];
  const requests = requestsRead.ok ? requestsRead.value : [];
  const sharedDetails = sharedRead.ok ? sharedRead.value : [];
  const bookings = bookingsRead.ok ? bookingsRead.value : [];
  const removals = removalsRead.ok ? removalsRead.value : [];
  // A failed panel may still contain leads or actions for this rep.
  const anyPanelFailed = [requestsRead, sharedRead, bookingsRead, removalsRead].some(
    (read) => !read.ok,
  );
  const shown = new Set(sessions.map((s) => s.id));
  const empty =
    !shown.size &&
    !requests.length &&
    !sharedDetails.length &&
    !bookings.length &&
    !removals.length &&
    !anyPanelFailed;
  const firstRun = empty && !sessions.length;
  const steps = firstRun
    ? firstLeadSteps(profile, await getSetupProgress(rep.userId, profile))
    : null;
  const hasBooking = Boolean(parseBookingUrl(profile?.booking_url));
  const requested = new Set(requests.map((request) => request.sessionId));
  const followups = allFollowups.filter(
    (f) => shown.has(f.sessionId) && !requested.has(f.sessionId),
  );

  return (
    <div>
      {!hasBooking ? (
        <aside className={signal.bookingWarning}>
          <Link href="/settings/card#booking_url">Add a booking link</Link>
        </aside>
      ) : null}
      <Today
        owner={rep.userId}
        sessions={sessions}
        events={events}
        timezone={timezone}
        now={now}
        reviewBeforeLive={profile?.review_before_live ?? false}
        phoneOff={parseFollowupPrefs(profile?.followup_prefs).phone_off}
        action={live ? undefined : <DockActions mode="header" />}
        due={due}
        unopenedExtra={
          followups.length > 0 ? (
            <section className="mt-5">
              <h2 className="text-ink text-base font-semibold">
                Unopened cards · {followups.length}
              </h2>
              <p className="text-ink-3 mt-1">
                Follow-up drafts for cards that haven&rsquo;t been opened after a day.
              </p>
              <div className="mt-2.5 flex flex-col">
                {followups.map((item) => (
                  <FollowupCard key={item.sessionId} item={item} />
                ))}
              </div>
            </section>
          ) : null
        }
      />
      {live ? <DockActions mode="dock" /> : null}
      {steps ? <FirstRunChecklist steps={steps} /> : null}

      <EmailAlertsNotice />

      {sharedRead.ok ? (
        <SharedDetailsList initial={sharedDetails} />
      ) : (
        <PanelError label="Shared details" />
      )}

      {!removalsRead.ok ? <PanelError label="Prospect removals" /> : null}
      {removals.length > 0 ? (
        <section className="mt-4" aria-label="Prospect removals">
          <h2 className="text-ink text-base font-semibold">Prospect removals</h2>
          <ul className="text-ink-2 mt-2 flex flex-col gap-1.5 text-sm">
            {removals.map((removal) => (
              <li key={removal.id}>
                {removal.status === 'pending'
                  ? 'Prospect details hidden'
                  : removal.status === 'restored'
                    ? 'Prospect page restored'
                    : 'Prospect details erased'}
                {removal.eventName ? ` (${removal.eventName})` : ''} ·{' '}
                {formatInZone(removal.removedAt, timezone)}
                {removal.status === 'pending' ? (
                  <>
                    {removal.restorable ? (
                      <>
                        {' · Permanently deleted after seven days.'}
                        <RestoreProspect id={removal.id} />
                      </>
                    ) : (
                      ' · Awaiting permanent deletion.'
                    )}
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!bookingsRead.ok ? <PanelError label="Upcoming bookings" /> : null}
      {bookings.length > 0 ? (
        <section className="mt-4">
          <h2 className="text-ink text-base font-semibold">
            Upcoming bookings · {bookings.length}
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5 text-sm">
            {bookings.map((b) => (
              <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-ink">{b.name ?? b.email ?? 'Someone'}</span>
                <span className="text-ink-2">
                  {formatInZone(b.startsAt, timezone)}
                  {b.sessionId ? (
                    <>
                      {' · '}
                      <Link
                        href={`/sessions/${b.sessionId}/edit`}
                        className="underline underline-offset-2"
                      >
                        Conversation
                      </Link>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

type PanelRead<T> = { ok: true; value: T } | { ok: false };

/** An optional panel's read: a failure is logged and shown as a notice, never thrown. */
async function panel<T>(tag: string, read: () => Promise<T>): Promise<PanelRead<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'dashboard_panel_failed',
        panel: tag,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return { ok: false };
  }
}

function PanelError({ label }: { label: string }) {
  return (
    <section className="mt-4" aria-label={label} role="status">
      <h2 className="text-ink text-base font-semibold">{label}</h2>
      <p className="text-ink-3 mt-1 text-sm">Couldn&rsquo;t load this right now.</p>
    </section>
  );
}
