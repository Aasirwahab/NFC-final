import { repSetupWarnings } from '../setup-warnings';
import { SharedDetailsList } from '@/components/shared-details';
import { getStaff } from '@/lib/auth/staff';
import { listUpcomingBookings } from '@/lib/db/bookings';
import { formatInZone } from '@/lib/booking/upcoming';
import { listCardLeads } from '@/lib/db/card-leads';
import { listProspectRequests } from '@/lib/db/requests';
import { listProspectRemovals } from '@/lib/db/removals';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import Link from 'next/link';
import {
  getProfile,
  getSetupProgress,
  hasPortfolioActivity,
  listEvents,
  listFollowups,
  listSessions,
} from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { needsWelcome, setupSteps } from '@/lib/rep/onboarding';
import { getSetup } from '@/lib/rep/onboarding-store';
import { FirstRun } from './first-run';
import { RestoreProspect } from './restore-prospect';
import { activeBoardEvent, boardDateContext, peopleHref } from '@/lib/rep/board';
import { dueFollowups } from '@/lib/rep/today';
import { dueReminders } from '@/lib/followup/store';
import { env } from '@/lib/env';
import { loadBatchReview } from '@/lib/autopilot/batch-view';
import { AutopilotToday } from '../autopilot/today-row';
import { loadAutopilot, plannedAutopilotSessions } from '@/lib/autopilot/view';
import { Today } from './today';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import signal from '../signal.module.css';
import { PageSlide } from '../page-slide';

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
  const panelEventId = event === 'all' ? undefined : activeBoardEvent(events, today)?.id;

  // Core reads throw (the error boundary handles them). The four optional panels
  // degrade on their own: a failure shows a notice in that panel, not a 500.
  const [
    sessions,
    allFollowups,
    requestsRead,
    sharedRead,
    bookingsRead,
    removalsRead,
    autopilotRead,
    autopilotPlans,
  ] = await Promise.all([
    listSessions(rep.userId, { board: true, pageReturns: env.RIGHT_MOMENT_ENABLED }),
    listFollowups(rep.userId, panelEventId, env.FOLLOWUP_COMPOSER_ENABLED),
    panel('requests', () => listProspectRequests(rep.userId, undefined, panelEventId)),
    panel('card_leads', () => listCardLeads(rep.userId)),
    panel('bookings', async () => listUpcomingBookings(rep.userId, Boolean(await getStaff()))),
    panel('removals', () => listProspectRemovals(rep.userId)),
    panel('autopilot', () =>
      env.AUTOPILOT_ENABLED ? loadAutopilot(rep.userId, now.getTime()) : Promise.resolve(null),
    ),
    panel('autopilot_plans', () =>
      env.AUTOPILOT_ENABLED
        ? plannedAutopilotSessions(rep.userId, now.getTime())
        : Promise.resolve([]),
    ),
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
    !removals.length;
  let firstRun = empty && anyPanelFailed ? <FirstRun practice={false} steps={[]} /> : null;
  if (empty && !anyPanelFailed) {
    // Setup is an extra: if it cannot be read, Today still opens.
    const [progress, setup] = await Promise.all([
      getSetupProgress(rep.userId, profile),
      env.ONBOARDING_ENABLED ? getSetup(rep.userId).catch(() => 'unreadable' as const) : null,
    ]);
    if (
      env.ONBOARDING_ENABLED &&
      setup !== 'unreadable' &&
      needsWelcome({
        setup,
        sessions: sessions.length,
        events: events.length,
        profile,
        progress,
      }) &&
      (setup || !(await hasPortfolioActivity(rep.userId).catch(() => true)))
    )
      redirect('/welcome');
    firstRun = (
      <FirstRun
        practice={Boolean(
          setup && setup !== 'unreadable' && setup.finished && setup.practice === 'ready',
        )}
        steps={setupSteps(profile, progress)}
      />
    );
  }
  const requested = new Set(requests.map((request) => request.sessionId));
  const followups = allFollowups.filter(
    (f) => shown.has(f.sessionId) && !requested.has(f.sessionId),
  );

  const batch = autopilotRead.ok ? await loadBatchReview(rep.userId, autopilotRead.value) : [];

  return (
    <PageSlide>
      <div className={signal.dashboard}>
        <Today
          owner={rep.userId}
          sessions={sessions}
          events={events}
          timezone={timezone}
          now={now}
          reviewBeforeLive={profile?.review_before_live ?? false}
          phoneOff={parseFollowupPrefs(profile?.followup_prefs).phone_off}
          setupWarnings={repSetupWarnings(profile?.booking_url)}
          rep={{ name: profile?.full_name, photoUrl: profile?.photo_url }}
          due={due}
          followups={followups}
          batch={batch}
          rightMoment={env.RIGHT_MOMENT_ENABLED}
          autopilot={
            env.AUTOPILOT_ENABLED ? (
              <AutopilotToday read={autopilotRead} timeZone={timezone} now={now} />
            ) : null
          }
          autopilotNeeds={
            autopilotRead.ok &&
            autopilotRead.value?.settings.enabled &&
            !autopilotRead.value.settings.paused
              ? autopilotRead.value.needs
              : undefined
          }
          autopilotPlanned={[
            ...(autopilotPlans.ok ? autopilotPlans.value : sessions.map(({ id }) => id)),
            ...(autopilotRead.ok
              ? (autopilotRead.value?.upcoming ?? [])
                  .filter(({ checking }) => checking)
                  .map(({ sessionId }) => sessionId)
              : []),
          ]}
          firstRun={firstRun}
        />
        {bookings.length ? (
          <details className={signal.folded}>
            <summary>Meetings · {bookings.length}</summary>
            <ul className={signal.foldedBody}>
              {bookings.map((b) => (
                <li key={b.id} className={signal.workRow}>
                  <span>
                    <bdi>{b.name ?? b.email ?? 'Someone'}</bdi>
                    <small>{formatInZone(b.startsAt, timezone)}</small>
                  </span>
                  {b.sessionId ? (
                    <Link href={`/sessions/${b.sessionId}/edit`}>Conversation</Link>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {sharedDetails.length ? (
          <details className={signal.folded}>
            <summary>Shared details · {sharedDetails.length}</summary>
            <div className={signal.foldedBody}>
              <SharedDetailsList initial={sharedDetails} />
            </div>
          </details>
        ) : null}
        {removals.length > 0 ? (
          <details className={signal.folded} data-alert={removals.some((item) => item.restorable)}>
            <summary>
              <span>Prospect removals · {removals.length}</span>
              {removals.some((item) => item.restorable) ? <strong>Restore</strong> : null}
            </summary>
            <ul className={signal.foldedBody}>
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
          </details>
        ) : null}
        {!requestsRead.ok ? <PanelError label="Replies" /> : null}
        {!sharedRead.ok ? <PanelError label="Shared details" /> : null}
        {!removalsRead.ok ? <PanelError label="Prospect removals" /> : null}
        {!bookingsRead.ok ? <PanelError label="Meetings" /> : null}
      </div>
    </PageSlide>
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
    <details className={signal.folded} data-alert aria-label={label}>
      <summary>
        <span>{label}</span>
        <strong>Couldn&rsquo;t load</strong>
      </summary>
      <p className={signal.foldedBody} role="status">
        Refresh Today to try again.
      </p>
    </details>
  );
}
