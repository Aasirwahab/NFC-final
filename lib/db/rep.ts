import 'server-only';
import { CALLBACK_CONSENT_VERSION } from '@/lib/landing/capture-view';
import { LEAD_IDENTITY_COLUMNS, withLeadIdentity } from '@/lib/domain/lead-label';
import { parseBookingUrl } from '@/lib/booking/link';
import type { BestTime, RequestChannel } from '@/lib/domain/prospect-requests-view';
import { readMany, readOne } from './read';
import { serviceClient } from './service';
import type { Row } from './types';

/**
 * Reads for the authenticated rep app.
 *
 * Every query here is scoped by `user_id` in the query itself. The service role
 * bypasses RLS, so RLS is not a check on this path at all — it is the backstop
 * for a future where something else queries the database (§22.6).
 */

export type EventSummary = Pick<
  Row<'events'>,
  'id' | 'name' | 'event_date' | 'location' | 'next_card_sequence' | 'target_cards'
>;

export async function listEvents(userId: string): Promise<EventSummary[]> {
  const result = await serviceClient()
    .from('events')
    .select('id, name, event_date, location, next_card_sequence, target_cards')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  return readMany('rep events read', result);
}

/** The problems the rep has written a playbook entry for, oldest first, up to the 20 that Setup lists (the capture form's fallback chips). */
export async function listPlaybookProblems(userId: string): Promise<string[]> {
  const result = await serviceClient()
    .from('playbook_entries')
    .select('problem')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(20);
  const rows = readMany('rep playbook read', result);
  return [...new Set(rows.map((e) => e.problem.trim()).filter(Boolean))];
}

/** The niches and quick-select problem sets configured for one event (§3). */
export type Niche = { name: string; problems: string[] };

export async function getEvent(
  userId: string,
  eventId: string,
): Promise<(EventSummary & { niches: Niche[] }) | null> {
  const result = await serviceClient()
    .from('events')
    .select('id, name, event_date, location, next_card_sequence, target_cards, niches')
    .eq('user_id', userId)
    .eq('id', eventId)
    .maybeSingle();

  const data = readOne('rep event read', result);
  if (!data) return null;

  return { ...data, niches: parseNiches(data.niches) };
}

/**
 * `events.niches` is jsonb, so it is whatever was written to it. Anything that
 * does not match the shape is dropped rather than rendered — a malformed niche
 * must not take the capture form down at an event.
 */
export function parseNiches(value: unknown): Niche[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry): Niche[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const name = (entry as { name?: unknown }).name;
    const problems = (entry as { problems?: unknown }).problems;
    if (typeof name !== 'string' || name.trim() === '') return [];

    return [
      {
        name,
        problems: Array.isArray(problems)
          ? problems.filter((p): p is string => typeof p === 'string' && p.trim() !== '')
          : [],
      },
    ];
  });
}

export type SessionListItem = Pick<
  Row<'sessions'>,
  | 'id'
  | 'event_id'
  | 'event_sequence_number'
  | 'colour_tag'
  | 'prospect_name'
  | 'prospect_company'
  | 'registered_at'
  | 'details_completed_at'
  | 'enrichment_status'
  | 'first_viewed_at'
  | 'linkedin_url'
  | 'prospect_email'
  | 'prospect_submitted_email'
  | 'prospect_submitted_phone'
> & {
  /** The linked card, when this lead has one. */
  cards: { code: string } | null;
};

function listLeadIdentity<T extends Parameters<typeof withLeadIdentity>[0]>(lead: T) {
  const { prospect_form_answers, card_leads, ...clean } = withLeadIdentity(lead);
  void prospect_form_answers;
  void card_leads;
  return clean;
}

const SESSION_LIST_COLUMNS =
  'id, event_id, event_sequence_number, colour_tag, prospect_name, prospect_company, ' +
  'registered_at, details_completed_at, enrichment_status, first_viewed_at, ' +
  `linkedin_url, prospect_email, prospect_submitted_email, prospect_submitted_phone, cards:cards!sessions_card_id_fkey(code), ${LEAD_IDENTITY_COLUMNS}`;

export type BoardSession = SessionListItem &
  Pick<
    Row<'sessions'>,
    | 'prospect_phone'
    | 'problems'
    | 'custom_problems'
    | 'memorable_info'
    | 'details_revision'
    | 'pitch_approved_revision'
  > & {
    profileIssue?: string;
    photoUrl?: string;
    view_count?: number;
    last_viewed_at?: string | null;
    has_rep_pitch: boolean;
    /** 'met_in_person' closes the follow-up without a send. */
    followup_outcome?: string | null;
    /** Set when the rep marked a follow-up sent. */
    followup_sent_at?: string | null;
    openRequest: {
      channel: RequestChannel;
      created_at: string;
      best_time?: BestTime | null;
    } | null;
    /** Every open request id on this lead, so Today can tell when the set changes. */
    openRequestIds?: string[];
    bookings: (Pick<Row<'bookings'>, 'status'> & Partial<Pick<Row<'bookings'>, 'starts_at'>>)[];
    /** When the prospect last opened the booking calendar. */
    bookingOpenedAt?: string | null;
    pageReturnedAt?: string | null;
    /** The latest send; followup_sent_at keeps only the first. */
    lastSentAt?: string | null;
    callbackRequestedAt?: string | null;
  };

export type SessionFilter = {
  eventId?: string;
  /** "tapped" / "not tapped" — the dashboard's most-used split (§15.2). */
  tapped?: boolean;
  enrichmentStatus?: Row<'sessions'>['enrichment_status'];
};

const SESSION_PAGE_SIZE = 500;

async function readSessionPages<T extends { id: string }>(
  readPage: (after?: string) => Promise<T[]>,
): Promise<T[]> {
  let page = await readPage();
  const rows = [...page];
  while (page.length === SESSION_PAGE_SIZE) {
    page = await readPage(page.at(-1)!.id);
    rows.push(...page);
  }
  return rows;
}

export function listSessions(
  userId: string,
  filter: SessionFilter & { board: true; pageReturns?: boolean },
): Promise<BoardSession[]>;
export function listSessions(userId: string, filter?: SessionFilter): Promise<SessionListItem[]>;
export async function listSessions(
  userId: string,
  filter: SessionFilter & { board?: boolean; pageReturns?: boolean } = {},
): Promise<SessionListItem[]> {
  const db = serviceClient();
  const sessionsQuery = (columns: string) => {
    let query = db
      .from('sessions')
      .select(columns)
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .or('card_id.not.is.null,details_revision.gt.0,details_completed_at.not.is.null');

    if (filter.eventId) query = query.eq('event_id', filter.eventId);
    if (filter.enrichmentStatus) query = query.eq('enrichment_status', filter.enrichmentStatus);
    if (filter.tapped === true) query = query.not('first_viewed_at', 'is', null);
    if (filter.tapped === false) query = query.is('first_viewed_at', null);
    return query;
  };

  if (filter.board) {
    type BoardRow = Omit<BoardSession, 'has_rep_pitch' | 'openRequest' | 'openRequestIds'> & {
      rep_pitch: string | null;
      prospect_requests: (NonNullable<BoardSession['openRequest']> & {
        id: string;
        status: string;
      })[];
      booking_opens?: { occurred_at: string }[];
      page_returns?: { occurred_at: string }[];
      prospect_consent_at: string | null;
      callback_events?: { occurred_at: string }[];
      followup_events?: { created_at: string }[];
    };
    const readPage = async (after?: string) => {
      let query = sessionsQuery(
        `${SESSION_LIST_COLUMNS}, view_count, last_viewed_at, prospect_phone, prospect_consent_at, problems, custom_problems, memorable_info, details_revision, pitch_approved_revision, followup_outcome, followup_sent_at, rep_pitch, bookings(status, starts_at), prospect_requests(id, status, channel, created_at, best_time), booking_opens:session_events(occurred_at), callback_events:session_events(occurred_at), followup_events(created_at)${filter.pageReturns ? ', page_returns:session_events(occurred_at)' : ''}`,
      )
        .eq('prospect_requests.status', 'open')
        // Two reads of one table: without its own alias, each filter lands on the wrong one.
        .eq('booking_opens.type', 'booking_opened')
        .order('occurred_at', { referencedTable: 'booking_opens', ascending: false })
        .limit(1, { referencedTable: 'booking_opens' })
        .eq('callback_events.type', 'contact_captured')
        .eq('callback_events.meta->>source', 'prospect_page')
        .eq('callback_events.meta->>consent_version', CALLBACK_CONSENT_VERSION)
        .order('occurred_at', { referencedTable: 'callback_events', ascending: false })
        .limit(1, { referencedTable: 'callback_events' })
        .eq('followup_events.kind', 'marked_sent')
        .order('created_at', { referencedTable: 'followup_events', ascending: false })
        .limit(1, { referencedTable: 'followup_events' })
        .order('id')
        .limit(SESSION_PAGE_SIZE);
      if (filter.pageReturns) {
        query = query
          .eq('page_returns.type', 'page_returned')
          .order('occurred_at', { referencedTable: 'page_returns', ascending: false })
          .limit(1, { referencedTable: 'page_returns' });
      }
      if (after) query = query.gt('id', after);
      return readMany('rep sessions read', await query.returns<BoardRow[]>());
    };

    const rows = await readSessionPages(readPage);
    return rows.map(
      ({
        rep_pitch,
        prospect_requests,
        booking_opens,
        page_returns,
        followup_events,
        prospect_consent_at,
        callback_events,
        ...row
      }) => {
        const openRequest = prospect_requests.find(({ status }) => status === 'open');
        return {
          ...listLeadIdentity(row),
          has_rep_pitch: Boolean(rep_pitch?.trim()),
          bookingOpenedAt: booking_opens?.[0]?.occurred_at ?? null,
          ...(filter.pageReturns ? { pageReturnedAt: page_returns?.[0]?.occurred_at ?? null } : {}),
          lastSentAt: followup_events?.[0]?.created_at ?? null,
          callbackRequestedAt:
            row.prospect_submitted_email &&
            Date.parse(callback_events?.[0]?.occurred_at ?? '') ===
              Date.parse(prospect_consent_at ?? '')
              ? prospect_consent_at
              : null,
          openRequestIds: prospect_requests
            .filter(({ status }) => status === 'open')
            .map(({ id }) => id),
          openRequest: openRequest
            ? {
                channel: openRequest.channel,
                created_at: openRequest.created_at,
                best_time: openRequest.best_time ?? null,
              }
            : null,
        };
      },
    );
  }

  const query = sessionsQuery(SESSION_LIST_COLUMNS).order('registered_at', { ascending: false });
  return readMany('rep sessions read', await query.returns<SessionListItem[]>()).map(
    listLeadIdentity,
  );
}

const EVENT_COUNT_COLUMNS =
  'id, event_id, card_id, first_viewed_at, problems, custom_problems, enrichment_status, details_revision, pitch_approved_revision, rep_pitch, bookings(status)';

type EventCountRow = Pick<
  Row<'sessions'>,
  | 'id'
  | 'event_id'
  | 'card_id'
  | 'first_viewed_at'
  | 'problems'
  | 'custom_problems'
  | 'enrichment_status'
  | 'details_revision'
  | 'pitch_approved_revision'
  | 'rep_pitch'
> & { bookings: { status: string }[] };

/** What the event detail adds: when they were met, whether details are saved, and the card. */
type EventDetailRow = EventCountRow &
  Pick<Row<'sessions'>, 'registered_at' | 'details_completed_at'> & {
    cards: Pick<
      Row<'cards'>,
      'status' | 'written_at' | 'verified_at' | 'screen_issued_at' | 'prospect_details_removed'
    > | null;
  };

async function readEventSessions<T extends EventCountRow>(
  userId: string,
  eventId: string | undefined,
  columns: string,
) {
  const db = serviceClient();
  const readPage = async (after?: string) => {
    let query = db
      .from('sessions')
      .select(columns)
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .or('card_id.not.is.null,details_revision.gt.0,details_completed_at.not.is.null')
      .order('id')
      .limit(SESSION_PAGE_SIZE);
    if (eventId) query = query.eq('event_id', eventId);
    if (after) query = query.gt('id', after);
    return readMany('rep event count sessions read', await query.returns<T[]>());
  };

  const sessions = await readSessionPages(readPage);
  return sessions.map(({ rep_pitch, ...session }) => ({
    ...session,
    has_rep_pitch: Boolean(rep_pitch?.trim()),
  }));
}

/** The lean read the Events list uses. */
export function listEventCountSessions(userId: string, eventId?: string) {
  return readEventSessions<EventCountRow>(userId, eventId, EVENT_COUNT_COLUMNS);
}

/** The wider read for one event's detail screen (adds the card and the times). */
export function listEventDetailSessions(userId: string, eventId: string) {
  return readEventSessions<EventDetailRow>(
    userId,
    eventId,
    `${EVENT_COUNT_COLUMNS}, registered_at, details_completed_at, cards:cards!sessions_card_id_fkey(status, written_at, verified_at, screen_issued_at, prospect_details_removed)`,
  );
}

/**
 * One session, for the add-details form. This is the ONE read that includes
 * `memorable_info`: the rep wrote it and needs to edit it (§10.2). It never
 * leaves the authenticated app.
 */
export async function getSessionForRep(
  userId: string,
  sessionId: string,
): Promise<Row<'sessions'> | null> {
  const result = await serviceClient()
    .from('sessions')
    .select(`*, ${LEAD_IDENTITY_COLUMNS}`)
    .eq('user_id', userId)
    .eq('id', sessionId)
    .is('erasure_requested_at', null)
    .maybeSingle();

  const session = readOne('rep session read', result);
  return session ? withLeadIdentity(session) : null;
}

/**
 * The rep's own live session, or null when it is not theirs, voided, or pending the
 * prospect's removal. Paid routes check this before spending the daily budget; the RPC that
 * follows refuses the same sessions again under the row lock.
 */
export async function liveRepSession(
  userId: string,
  sessionId: string,
): Promise<Pick<
  Row<'sessions'>,
  'id' | 'card_id' | 'details_completed_at' | 'problems' | 'custom_problems'
> | null> {
  return readOne(
    'live session read',
    await serviceClient()
      .from('sessions')
      .select('id, card_id, details_completed_at, problems, custom_problems')
      .eq('id', sessionId)
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null)
      .maybeSingle(),
  );
}

export async function getProfile(userId: string): Promise<Row<'profiles'> | null> {
  const result = await serviceClient().from('profiles').select('*').eq('id', userId).maybeSingle();
  return readOne('rep profile read', result);
}

export async function getBusinessProfile(userId: string): Promise<Row<'business_profiles'> | null> {
  const result = await serviceClient()
    .from('business_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  return readOne('rep business profile read', result);
}

/** A no-tap follow-up draft waiting for the rep to send by hand (§19.3). */
export type FollowupItem = {
  sessionId: string;
  channel: 'linkedin' | 'email' | 'none';
  text: string;
  prospectName: string | null;
  prospectCompany: string | null;
  linkedinUrl: string | null;
  prospectEmail: string | null;
  sequence: number;
  colour: string;
};

/**
 * Unsent drafts for live sessions that still haven't been opened.
 *
 * One query, not two: the draft row embeds its session (one-to-one), and the
 * ownership filter (`user_id`) sits on the embedded session. It used to read the
 * sessions first and the drafts second, which is a second round trip to the
 * database on the Today page.
 */
export async function listFollowups(
  userId: string,
  eventId?: string,
  composerEnabled = false,
): Promise<FollowupItem[]> {
  const query = serviceClient()
    .from('followup_drafts')
    .select(
      `session_id, channel, draft_text, sessions!inner(prospect_name, prospect_company, linkedin_url, prospect_email, event_sequence_number, colour_tag, ${LEAD_IDENTITY_COLUMNS})`,
    )
    .eq('sessions.user_id', userId)
    .eq('sessions.status', 'active')
    .is('sessions.erasure_requested_at', null)
    .is('sessions.first_viewed_at', null)
    .is('sessions.followup_outcome', null)
    .is('sent_at', null)
    .order('generated_at', { ascending: true });

  if (eventId) query.eq('sessions.event_id', eventId);
  const seen = new Set<string>();
  return readMany('rep follow-ups read', await query).flatMap((d) => {
    if (!d.sessions || seen.has(d.session_id)) return [];
    const s = withLeadIdentity(d.sessions);
    seen.add(d.session_id);
    return [
      {
        sessionId: d.session_id,
        channel: (composerEnabled || ['linkedin', 'email', 'none'].includes(d.channel)
          ? d.channel
          : 'none') as FollowupItem['channel'],
        text: d.draft_text,
        prospectName: s.prospect_name,
        prospectCompany: s.prospect_company,
        linkedinUrl: s.linkedin_url,
        prospectEmail: s.prospect_email,
        sequence: s.event_sequence_number,
        colour: s.colour_tag,
      },
    ];
  });
}

export type SetupProgress = {
  photo: boolean;
  business: boolean;
  booking: boolean;
  playbook: boolean;
  tapTested: boolean;
};

/** What the rep has done to get ready: drives the first-run checklist. */
export async function getSetupProgress(
  userId: string,
  loadedProfile?: Pick<Row<'profiles'>, 'photo_url' | 'booking_url' | 'pitch_hook'> | null,
): Promise<SetupProgress> {
  const db = serviceClient();
  const [profile, businessResult, playbook, tapped] = await Promise.all([
    loadedProfile === undefined ? getProfile(userId) : loadedProfile,
    db.from('business_profiles').select('tagline, services').eq('user_id', userId).maybeSingle(),
    db.from('playbook_entries').select('id').eq('user_id', userId).limit(1),
    // A registration can come from a physical card or a scanned Phone Card QR.
    db.from('sessions').select('id').eq('user_id', userId).limit(1),
  ]);
  const business = readOne('rep setup business read', businessResult);
  return {
    photo: Boolean(profile?.photo_url?.trim()),
    business: Boolean(
      business?.tagline?.trim() ||
      business?.services.some((service) => service.trim()) ||
      profile?.pitch_hook?.trim(),
    ),
    booking: Boolean(parseBookingUrl(profile?.booking_url)),
    playbook: readMany('rep setup playbook read', playbook).length > 0,
    tapTested: readMany('rep setup tap read', tapped).length > 0,
  };
}

/** A rep may have edited their portfolio while first-time setup was switched off. */
export async function hasPortfolioActivity(userId: string): Promise<boolean> {
  const db = serviceClient();
  const tables = ['business_profiles', 'knowledge_base', 'showcase_items'] as const;
  const results = await Promise.all(
    tables.map((table) =>
      db.from(table).select('user_id').eq('user_id', userId).limit(1).maybeSingle(),
    ),
  );
  return results.some((result) => readOne('rep portfolio activity read', result) !== null);
}
