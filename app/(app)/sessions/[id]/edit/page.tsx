import { crmSummary } from '@/lib/crm/store';
import { leadCopy } from '@/lib/crm/types';
import { retryCrm, saveCrmDetails } from '@/app/(app)/settings/crm/actions';
import { Button } from '@/components/ui/button';
import { LEGACY_PAGE } from '@/lib/landing/page-switches';
import { hasSavedLead } from '@/lib/capture/lead-validation';
import { speechModel } from '@/lib/capture/speech';
import { conversation } from '@/lib/domain/conversation';
import { ProspectRequestInbox } from '@/components/prospect-request-inbox';
import { latestRequestStatus, listProspectRequests } from '@/lib/db/requests';
import { parseContactFormAnswers } from '@/lib/domain/contact-form';
import { notFound } from 'next/navigation';
import {
  getEvent,
  getSessionForRep,
  getProfile,
  getBusinessProfile,
  listEvents,
  listPlaybookProblems,
  listSessions,
} from '@/lib/db/rep';
import { peopleLeads } from '../../../people/people-board';
import { Neighbours } from './neighbours';
import { CaptureRun } from './run';
import { previewForRep, shownPitch } from '@/lib/db/landing';
import { emailFinderOn } from '@/lib/enrich/email/store';
import { companyDomain, nameKey } from '@/lib/enrich/email/match';
import { loadLeadFacts } from '@/lib/enrich/person/store';
import { eventSections } from '@/lib/rep/people';
import s from './session.module.css';
import { matchesPeopleList, parsePeopleNav } from '../../../people/next-contact';
import { ensureLeadPage, leadFollowupOffer, savedLeadPage } from '@/lib/db/lead-page';
import { firstEmailLinks } from '@/lib/followup/first-email';
import { emailHref } from '@/lib/landing/contact-links';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { lookupSearchConfigured } from '@/lib/search/server';
import { sessionDetailsSchema } from '@/lib/schemas/sessions';
import { firstUsable } from './session-layout';
import { enrichmentDisabled, chatUsesMock, visionModel } from '@/lib/ai/models';
import { requireRep } from '@/lib/db/server';
import { PageActivity } from './page-activity';
import { DetailsForm } from './details-form';
import { ReachBy } from './reach-by';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { effectiveChannel, reachOptions } from '@/lib/domain/reach-by';
import { hasConversation, primaryProblem, publicEventName } from '@/lib/domain/pitch';
import { reachTargets } from '@/lib/rep/reach';
import { draftForChannel } from '@/lib/followup/draft';
import { requestChannels, type RequestChannel } from '@/lib/domain/prospect-requests-view';
import { MarkBooked } from './mark-booked';
import { formatInZone } from '@/lib/booking/upcoming';
import { isUuid } from '@/lib/domain/ids';
import {
  boardDateContext,
  boardLeadState,
  boardTimestamp,
  leadGroup,
  sentMovesToWaiting,
  relativeTime,
} from '@/lib/rep/board';
import { cardServesPage, pageAvailability } from '@/lib/domain/render-state';
import { leadProgress } from '@/lib/rep/lead-progress';
import { emailEntryHref, resolveTab } from '@/lib/domain/lead-tabs';
import { LeadSummary } from './lead-summary';
import { AutopilotStatus } from '../../../autopilot/status';
import { getAutopilotSettings, leadSend } from '@/lib/autopilot/view';
import { getConnection } from '@/lib/mailbox';
import { PlanSection } from './plan-section';
import { readPlan } from '@/lib/enrich/plan';
import { loadNeedsSummary } from '@/lib/db/needs-summary';
import { AboutThem } from './about-them';
import { ResearchCard } from './research-card';
import type { Research } from '@/lib/enrich/research';
import { Composer } from './composer';
import { loadComposerState, readVersion } from '@/lib/followup/store';
import { aiDraft, approvedPoint, confirmedLinkedin } from '@/lib/followup/context';
import {
  bestChannel,
  composerChannels,
  composerContacts,
  toComposerChannel,
  type ComposerChannel,
} from '@/lib/followup/composer';

export const metadata = { title: 'Add details' };
export const dynamic = 'force-dynamic';

/**
 * Phase two of capture (spec §10.2): the rep steps aside and fills this in,
 * minutes after the handover. This is where the full capture form lives — not at
 * the table.
 *
 * Sessions can be reopened and edited at any time, before or after the prospect
 * taps. There is no "locked after save".
 */
export default async function EditSessionPage({
  params,
  searchParams,
}: PageProps<'/sessions/[id]/edit'>) {
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const session = await getSessionForRep(rep.userId, id);
  if (!session) notFound();
  const resumeCapture = !hasSavedLead(session);
  const { captureEvent } = await searchParams;
  async function loadAction(next: string) {
    'use server';
    if (!isUuid(next)) notFound();
    return renderSession({
      params: Promise.resolve({ id: next }),
      searchParams: Promise.resolve({}),
    });
  }
  return (
    <CaptureRun
      key={id + (resumeCapture ? '-capture' : '-saved')}
      owner={rep.userId}
      initial={id}
      eventId={captureEvent === session.event_id ? session.event_id : undefined}
      loadAction={loadAction}
      resumeCapture={resumeCapture}
    >
      {await renderSession({ params, searchParams }, session)}
    </CaptureRun>
  );
}
async function renderSession(
  { params, searchParams }: PageProps<'/sessions/[id]/edit'>,
  stored?: NonNullable<Awaited<ReturnType<typeof getSessionForRep>>>,
) {
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const {
    registered,
    tab: tabParam,
    reminder: reminderParam,
    from,
    event: eventParam,
    filter: filterParam,
    noContact,
    recovery,
  } = await searchParams;
  // Opened from a People list: only its shape (chip key, event id) rides in the URL.
  const peopleNav = parsePeopleNav({ from, event: eventParam, filter: filterParam, noContact });

  const session = stored ?? (await getSessionForRep(rep.userId, id));
  if (!session) notFound();
  const saved = hasSavedLead(session);

  const [
    event,
    events,
    { data: card },
    playbookProblems,
    requests,
    requestStatus,
    profile,
    business,
    { data: bookings },
    boardSessions,
    { data: joinedCaptures },
    autopilotSettings,
    autopilotSend,
    autopilotConnection,
    crm,
  ] = await Promise.all([
    getEvent(rep.userId, session.event_id),
    listEvents(rep.userId),
    session.card_id
      ? serviceClient()
          .from('cards')
          .select(
            'code, status, written_at, verified_at, screen_issued_at, prospect_details_removed',
          )
          .eq('id', session.card_id)
          .eq('user_id', rep.userId)
          .maybeSingle()
      : { data: null },
    // Fetched alongside the rest rather than after: whether it is needed depends on
    // the event, and a wasted small query costs less than a second round trip.
    listPlaybookProblems(rep.userId),
    listProspectRequests(rep.userId, id).catch(() => []),
    latestRequestStatus(rep.userId, id),
    getProfile(rep.userId),
    getBusinessProfile(rep.userId),
    // Owned: getSessionForRep above already proved the session is this rep's.
    serviceClient()
      .from('bookings')
      .select('id, provider, starts_at, created_at')
      .eq('session_id', id)
      .in('status', ['confirmed', 'rescheduled'])
      .order('provider')
      .order('created_at')
      .limit(1),
    // Also supply the next actionable name after a confirmed send.
    peopleNav || session.details_completed_at ? listSessions(rep.userId, { board: true }) : null,
    session.details_revision > 0
      ? serviceClient()
          .from('joined_lead_captures')
          .select('source_id, captured_at, details, events(name)')
          .eq('session_id', id)
          .order('captured_at', { ascending: false })
      : { data: null },
    env.AUTOPILOT_ENABLED ? getAutopilotSettings(rep.userId) : null,
    env.AUTOPILOT_ENABLED ? leadSend(rep.userId, id, session.prospect_email) : null,
    env.AUTOPILOT_ENABLED ? getConnection(rep.userId) : null,
    saved ? crmSummary(rep.userId, id) : null,
  ]);

  const crmLead = crm?.leads[0];
  const shared = [
    ...(session.prospect_submitted_email
      ? [{ label: 'Email', value: session.prospect_submitted_email }]
      : []),
    ...(session.prospect_submitted_phone
      ? [{ label: 'Phone', value: session.prospect_submitted_phone }]
      : []),
    ...parseContactFormAnswers(session.prospect_form_answers),
  ];
  const now = new Date();
  const { timezone } = boardDateContext(now, profile?.timezone ?? 'UTC');
  const cardActivity = session.first_viewed_at
    ? `Tapped ${relativeTime(session.first_viewed_at, now)}`
    : session.registered_by === 'manual'
      ? 'Linked'
      : `Linked ${relativeTime(session.registered_at, now)}`;
  const activeBooking = bookings?.[0] ?? null;
  const booked = activeBooking
    ? {
        id: activeBooking.id,
        manual: activeBooking.provider === 'manual',
        label: activeBooking.starts_at
          ? formatInZone(activeBooking.starts_at, timezone)
          : 'time in your calendar',
      }
    : null;
  // The prospect's open ask names the channel; the rep's own choice and first channel follow.
  const ask = requests[0] ?? null;
  const first = session.prospect_name?.trim().split(/\s+/)[0] || 'They';
  const prefs = parseFollowupPrefs(profile?.followup_prefs);
  const preferred = requestChannels.find((c) => c === session.preferred_channel) ?? null;
  const fallback = effectiveChannel({ asked: ask?.channel ?? null, preferred, prefs });
  const talked = hasConversation(session);
  const initialTab = resolveTab(
    typeof tabParam === 'string' ? tabParam : null,
    talked || Boolean(ask),
  );
  const canContact =
    session.status === 'active' &&
    session.followup_outcome !== 'dropped' &&
    !session.erasure_requested_at;
  const draftingEmail =
    saved &&
    canContact &&
    initialTab === 'follow' &&
    Boolean(
      emailHref(session.prospect_email) ||
      emailHref(session.prospect_submitted_email) ||
      ask?.channel === 'email',
    );
  const [pageCode, digitalPage, offer] = await Promise.all([
    draftingEmail ? ensureLeadPage(rep.userId, id) : null,
    saved ? savedLeadPage(rep.userId, id) : null,
    saved && canContact ? leadFollowupOffer(rep.userId, id) : null,
  ]);
  const draftInput = {
    prospectName: session.prospect_name,
    repFullName: profile?.full_name?.trim() || 'the team',
    eventName: publicEventName(event?.name),
    intent: conversation(session.custom_problems)?.intent,
    problem: primaryProblem({
      problems: session.problems,
      customProblems: session.custom_problems,
    }),
    businessName: business?.company_name ?? null,
    offer,
    links: firstEmailLinks(
      env.NEXT_PUBLIC_APP_URL,
      pageCode ?? digitalPage?.code ?? null,
      profile?.booking_url,
    ),
  };
  const reviewBeforeLive = Boolean(profile?.review_before_live);
  const leadState = boardLeadState(
    {
      first_viewed_at: session.first_viewed_at,
      problems: session.problems,
      custom_problems: session.custom_problems,
      enrichment_status: session.enrichment_status,
      has_rep_pitch: Boolean(session.rep_pitch),
      details_revision: session.details_revision,
      pitch_approved_revision: session.pitch_approved_revision,
      bookings: activeBooking ? [{ status: 'confirmed', starts_at: activeBooking.starts_at }] : [],
      followup_outcome: session.followup_outcome,
      followup_sent_at: session.followup_sent_at,
    },
    reviewBeforeLive,
  );
  const [composerState, linkedin] = await Promise.all([
    env.FOLLOWUP_COMPOSER_ENABLED ? loadComposerState(id) : null,
    confirmedLinkedin(session),
  ]);
  const composerContactsFor = composerState
    ? composerContacts(
        session,
        ask ? { channel: ask.channel, contact: ask.contact } : null,
        linkedin,
      )
    : null;
  // Today's reminder opens the exact version and channel it pinned, not the general composer.
  const pinned =
    composerState?.reminder && reminderParam === composerState.reminder.versionId
      ? await readVersion(id, composerState.reminder.versionId)
      : null;
  const leads = boardSessions
    ? peopleLeads(boardSessions, events, {
        timezone,
        reviewBeforeLive,
        phoneOff: prefs.phone_off,
        now,
      })
    : [];
  const ordered = peopleNav
    ? eventSections(
        leads.filter((x) => matchesPeopleList(x, peopleNav)),
        events.map((e) => ({ id: e.id, name: e.name, eventDate: e.event_date })),
      ).flatMap((section) => section.leads)
    : [];
  const queue = peopleNav ? ordered : leads;
  const index = queue.findIndex((x) => x.id === id);
  const nextName = [...queue.slice(index + 1), ...queue.slice(0, Math.max(0, index))].find(
    (x) => x.stage === 'Ready' || x.stage === 'Requested',
  )?.name;
  const targets = reachTargets(
    { ...session, linkedin_url: linkedin },
    ask ? { channel: ask.channel, contact: ask.contact } : null,
    draftInput,
  );
  if (session.linkedin_url && !linkedin && ask?.channel !== 'linkedin') {
    targets.linkedin = { href: null, text: null };
  }
  const noEmailHold =
    autopilotSettings?.enabled &&
    autopilotSend?.kind === 'first' &&
    autopilotSend.state === 'held' &&
    autopilotSend.reason === 'no_email';
  const linkedinWithoutEmail = Boolean(linkedin && (!targets.email.href || noEmailHold));
  const manualChannel = linkedinWithoutEmail
    ? 'linkedin'
    : noEmailHold && targets.whatsapp.href
      ? 'whatsapp'
      : noEmailHold && targets.text.href
        ? 'text'
        : null;
  const options = reachOptions(prefs, ask?.channel ?? null, first).filter(
    (o) => o.channel !== 'call' || targets.call.href,
  );
  if (manualChannel && !options.some((o) => o.channel === manualChannel)) {
    options.push({
      channel: manualChannel,
      label: { linkedin: 'LinkedIn', whatsapp: 'WhatsApp', text: 'Text' }[manualChannel],
      askedNote: null,
    });
  }
  const order = options.map((o) => o.channel);
  const channel =
    ask?.channel ??
    manualChannel ??
    firstUsable(order, (c) => !!targets[c].href && !targets[c].search) ??
    (fallback === 'call' && !targets.call.href ? (order[0] ?? null) : fallback);
  const composerOrder = order.map(toComposerChannel).filter((c): c is ComposerChannel => !!c);
  const reach =
    session.status === 'active' && composerState && composerContactsFor ? (
      <Composer
        key={id}
        sessionId={id}
        first={first}
        nextName={nextName}
        contacts={composerContactsFor}
        pinned={
          pinned
            ? {
                versionId: pinned.id,
                channel: pinned.channel as ComposerChannel,
                origin: pinned.origin === 'own' ? 'own' : 'ai',
                body: pinned.body,
                subject: pinned.subject,
              }
            : null
        }
        directLinkedin={linkedinWithoutEmail && !ask && !pinned}
        initialChannel={
          pinned
            ? (pinned.channel as ComposerChannel)
            : bestChannel(
                composerContactsFor,
                toComposerChannel(ask?.channel ?? null) ??
                  toComposerChannel(manualChannel) ??
                  firstUsable(composerOrder, (c) => !!composerContactsFor[c]) ??
                  toComposerChannel(channel),
              )
        }
        ai={
          Object.fromEntries(
            composerChannels.map((c) => {
              const stored = composerState.latest[c];
              return [
                c,
                stored?.origin === 'ai'
                  ? { body: stored.body, subject: stored.subject, versionId: stored.id }
                  : { ...aiDraft(c, draftInput), versionId: null },
              ];
            }),
          ) as Record<
            ComposerChannel,
            { body: string; subject: string | null; versionId: string | null }
          >
        }
        point={approvedPoint()}
        state={composerState}
        closed={
          session.followup_outcome === 'replied'
            ? 'replied'
            : !canContact
              ? 'dropped'
              : activeBooking
                ? 'booked'
                : null
        }
        request={ask ? { id: ask.id, channel: ask.channel, contact: ask.contact } : null}
        timeZone={timezone}
      />
    ) : canContact && saved ? (
      <ReachBy
        key={id}
        sessionId={id}
        first={first}
        nextName={nextName}
        initial={channel}
        request={
          ask ? { id: ask.id, channel: ask.channel as RequestChannel, contact: ask.contact } : null
        }
        options={options}
        targets={targets}
        metInPerson={session.followup_outcome === 'met_in_person'}
        movesToWaiting={sentMovesToWaiting(leadState, { cardFree: !session.card_id })}
        chips={session.problems.map((p) => p.trim()).filter(Boolean)}
        shareText={draftForChannel('whatsapp', draftInput)?.text ?? ''}
      />
    ) : null;
  const showManual = Boolean(noEmailHold && manualChannel && canContact && reach);
  const showAutopilot = autopilotSettings?.enabled && !showManual;
  const steps = leadProgress({
    registered_at: session.registered_at,
    card_id: digitalPage?.code ?? pageCode ?? session.card_id,
    card_ok:
      Boolean(pageCode) ||
      (digitalPage ? cardServesPage(digitalPage) : card ? cardServesPage(card) : false),
    availability:
      !talked && (digitalPage || pageCode) ? 'ready' : pageAvailability(session, reviewBeforeLive),
    enrichment_status: session.enrichment_status,
    enrichment_completed_at: session.enrichment_completed_at,
    rep_pitch: session.rep_pitch,
    rep_pitch_edited_at: session.rep_pitch_edited_at,
    pitch_approved_at: session.pitch_approved_at,
    pitch_approved_revision: session.pitch_approved_revision,
    details_revision: session.details_revision,
    first_viewed_at: session.first_viewed_at,
    booking: activeBooking ? { created_at: activeBooking.created_at } : null,
  });
  // The header flame is the board's own Hot group: tapped, nothing asked, not booked.
  const hot = leadGroup(leadState, Boolean(ask), { cardFree: !session.card_id }) === 'hot';
  const formatTimestamp = boardTimestamp(boardDateContext(now, timezone));
  const askAt = ask ? Date.parse(ask.createdAt) : NaN;
  const summaryEnabled = env.NEEDS_SUMMARY_ENABLED;
  const plan = env.PLAN_PITCH_ENABLED && !summaryEnabled ? readPlan(session.research) : null;
  const peopleNavigation = peopleNav ? (
    <Neighbours owner={rep.userId} id={id} nav={peopleNav} order={ordered.map((x) => x.id)} />
  ) : null;
  const [resolved, facts, needsSummary] = await Promise.all([
    session.details_completed_at
      ? previewForRep(rep.userId, id, pageCode ?? digitalPage?.code)
      : null,
    session.details_completed_at ? loadLeadFacts(id) : null,
    summaryEnabled
      ? loadNeedsSummary(
          rep.userId,
          session,
          ask?.kind ??
            (requestStatus?.status === 'open'
              ? requestStatus.kind === 'call'
                ? 'call'
                : 'details'
              : null),
          Boolean(activeBooking),
        )
      : null,
  ]);
  const lead = (
    <>
      <LeadSummary
        company={null}
        eventName={null}
        bestTime={ask?.bestTime}
        ask={
          ask
            ? {
                channel: ask.channel as RequestChannel,
                at: ask.createdAt,
                when: Number.isFinite(askAt)
                  ? formatTimestamp(askAt).replace(/^Today /, '')
                  : 'Unknown time',
              }
            : null
        }
        steps={steps}
        now={now}
        timeZone={timezone}
      />
    </>
  );
  return (
    <DetailsForm
      key={id}
      navigation={peopleNavigation}
      hubspotCopy={
        crmLead?.state
          ? leadCopy[crmLead.state]
          : crmLead?.earlier
            ? 'Earlier person'
            : crm && !crm.connection
              ? 'HubSpot not connected'
              : undefined
      }
      hubspotSent={crm?.copied}
      hubspotRetry={
        crmLead?.state === 'no_answer' &&
        crm?.connection?.status === 'connected' && (
          <form action={retryCrm.bind(null, id)}>
            <Button type="submit" variant="secondary">
              Try again
            </Button>
          </form>
        )
      }
      hubspotDetails={
        saved &&
        crm?.connection?.status === 'connected' &&
        crmLead && (
          <form action={saveCrmDetails.bind(null, id)} className="grid gap-3">
            <label>
              Job title
              <input name="title" defaultValue={crmLead.job_title ?? ''} maxLength={120} />
            </label>
            <label>
              Agreed next step
              <textarea
                name="next"
                defaultValue={crmLead.next_step ?? ''}
                maxLength={500}
                rows={2}
              />
            </label>
            <Button type="submit" variant="secondary">
              Save HubSpot details
            </Button>
          </form>
        )
      }
      canRewrite={!enrichmentDisabled()}
      showPitch={LEGACY_PAGE}
      pageOffer={resolved?.offer}
      callCount={leads.filter((x) => x.group === 'hot').length}
      photo={facts?.usedForPitch ? facts.facts.photoUrl : null}
      live={steps[1]?.reached}
      pitch={resolved ? shownPitch(resolved) : session.rep_pitch || session.generated_pitch}
      requests={
        canContact && <ProspectRequestInbox initial={requests} sessionId={id} showAbove={1} />
      }
      activity={
        <PageActivity
          session={session}
          userId={rep.userId}
          timezone={timezone}
          hasLeadPage={Boolean(digitalPage || pageCode)}
        />
      }
      needsSummary={needsSummary}
      folds={
        <>
          {needsSummary && needsSummary.kept !== null && (
            <details className={s.panel}>
              <summary>How we know</summary>
              <p className="text-ink-2 text-sm">
                Kept private: {needsSummary.kept} {needsSummary.kept === 1 ? 'detail' : 'details'}
              </p>
            </details>
          )}
          {plan && (
            <details className={s.panel} id="plan">
              <summary>Plan (only you)</summary>
              <PlanSection plan={plan} />
            </details>
          )}
          {env.RESEARCH_WEB_SEARCH_ENABLED && session.details_completed_at && (
            <details className={s.panel} id="research">
              <summary>Research</summary>{' '}
              <ResearchCard
                sessionId={id}
                company={session.prospect_company}
                website={session.prospect_website}
                research={session.research as Partial<Research> | null}
                writing={
                  session.enrichment_status === 'queued' ||
                  session.enrichment_status === 'processing'
                }
                edited={Boolean(session.rep_pitch)}
              />
            </details>
          )}
          {session.linkedin_url && (
            <details className={s.panel} id="about">
              <summary>About them</summary>
              <AboutThem sessionId={id} linkedinUrl={session.linkedin_url} />
            </details>
          )}
        </>
      }
      lead={lead}
      booking={<MarkBooked sessionId={id} booked={booked} />}
      hot={hot}
      initialTab={initialTab}
      recoverySearch={recovery === 'linkedin' || recovery === 'searched'}
      hasFollowUp={Boolean(env.FOLLOWUP_COMPOSER_ENABLED) || saved || Boolean(ask)}
      reach={
        showAutopilot && autopilotSend ? (
          <AutopilotStatus
            sessionId={id}
            settings={autopilotSettings}
            send={autopilotSend}
            connected={autopilotConnection?.status === 'connected'}
            submittedEmail={session.prospect_submitted_email}
            now={now}
            timezone={timezone}
          />
        ) : showManual ? (
          <>
            {reach}
            <a
              className="text-ink-2 inline-flex min-h-11 items-center text-sm underline"
              href={emailEntryHref(id)}
            >
              Add email
            </a>
          </>
        ) : (
          reach
        )
      }
      manualFollowUp={showAutopilot && autopilotSend ? reach : null}
      session={{ ...session, needs_summary: null }}
      niches={event?.niches ?? []}
      fallbackProblems={playbookProblems}
      eventName={event?.name ?? null}
      cardCode={card?.code ?? ''}
      cardActivity={card?.code ? cardActivity : undefined}
      events={events.map((e) => ({ id: e.id, name: e.name }))}
      lookupEnabled={lookupSearchConfigured()}
      timingsEnabled={env.TIMINGS_ENABLED}
      scanEnabled={visionModel() !== null}
      fastScan={visionModel('fallback') !== null}
      aiEnabled={!chatUsesMock('note')}
      speechEnabled={speechModel() !== null}
      finderEnabled={
        emailFinderOn() &&
        !!nameKey(session.prospect_name) &&
        !!companyDomain(session.prospect_website) &&
        !session.prospect_email &&
        !session.prospect_submitted_email
      }
      justRegistered={registered === '1'}
    >
      {requestStatus?.status === 'done' || requestStatus?.status === 'withdrawn' ? (
        <p className="text-ink-2 my-3 text-sm">
          {requestStatus.kind === 'call' ? 'Call request' : 'Details request'}{' '}
          {requestStatus.status === 'done' ? 'completed' : 'withdrawn'}.
        </p>
      ) : null}

      {joinedCaptures?.length ? (
        <details className={s.panel}>
          <summary>Joined captures · {joinedCaptures.length}</summary>
          {joinedCaptures.map((capture) => {
            const fields = sessionDetailsSchema.safeParse(capture.details);
            if (!fields.success) return null;
            const d = fields.data;
            const values = [
              d.prospect_name,
              d.prospect_company,
              d.prospect_email,
              d.prospect_phone,
              d.prospect_website,
              d.linkedin_url,
              d.niche,
              ...d.problems,
              d.custom_problems,
              d.memorable_info,
            ].filter(Boolean);
            return (
              <section key={capture.source_id} className="grid gap-1 wrap-anywhere">
                <strong>
                  {formatTimestamp(Date.parse(capture.captured_at))}
                  {capture.events?.name ? ' · ' + capture.events.name : ''}
                </strong>
                <ul>
                  {values.map((value, index) => (
                    <li key={index} dir="auto" className="whitespace-pre-wrap">
                      {value}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </details>
      ) : null}
      {shared.length ? (
        <section className="border-line bg-surface my-4 rounded-xl border p-4">
          <h2 className="text-ink font-semibold">Shared by the prospect</h2>
          <dl className="mt-2 space-y-2 text-sm wrap-anywhere">
            {shared.map(({ label, value }, index) => (
              <div key={index}>
                <dt className="text-ink-2 font-medium">{label}</dt>
                <dd className="text-ink whitespace-pre-wrap">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </DetailsForm>
  );
}
