import 'server-only';
import { readMany, readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { leadLabel } from '@/lib/domain/lead-label';
import { getConnection, type Connection } from '@/lib/mailbox';
import { confirmedLinkedin } from '@/lib/followup/context';
import { phoneHref, whatsappHref } from '@/lib/landing/contact-links';
import type { ManualChannel } from './copy';
import { LATE_MS } from './schedule';
import type { SendKind } from './types';

/** What the rep's screens show. Every read is scoped to the signed-in rep. */

export type SendItem = {
  sessionId: string;
  kind: SendKind;
  name: string;
  email: string | null;
  version: number;
  dueAt: number | null;
  subject: string;
  body: string;
  limitDeferred?: boolean;
  sendNow?: boolean;
  sending?: boolean;
  checking?: boolean;
};
export type NeedItem = SendItem & { reason: string; manualChannel?: ManualChannel };

export type AutopilotSettings = {
  enabled: boolean;
  paused: boolean;
  bouncePaused?: boolean;
  sendMinute: number;
  approvedCount: number;
};

type Row = {
  session_id: string;
  kind: string;
  state: string;
  reason: string | null;
  due_at: string | null;
  limit_deferred?: boolean;
  send_now_version?: number | null;
  version: number;
  subject: string | null;
  body: string | null;
  to_email: string | null;
  sessions: {
    prospect_name: string | null;
    prospect_company: string | null;
    linkedin_url?: string | null;
    prospect_email?: string | null;
    prospect_phone?: string | null;
    prospect_submitted_phone?: string | null;
  };
};

/** Waiting for a machine, or for the rep's own switch: nothing to ask the rep. */
const QUIET = new Set(['paused', 'rep_hold']);

/** A saved email replaces "no email" as soon as the queued plan runs. */
function checking(row: Pick<Row, 'state' | 'reason'>, savedEmail?: string | null) {
  return (
    row.state === 'held' &&
    (row.reason === 'checking' || (row.reason === 'no_email' && Boolean(savedEmail?.trim())))
  );
}

/** Pure: what goes out, and what needs the rep. A planned one hours late needs them too. */
export function sortSends(rows: Row[], now: number): { upcoming: SendItem[]; needs: NeedItem[] } {
  const upcoming: SendItem[] = [];
  const needs: NeedItem[] = [];
  for (const row of rows) {
    const dueAt = row.due_at ? Date.parse(row.due_at) : null;
    const item: SendItem = {
      sessionId: row.session_id,
      kind: row.kind as SendKind,
      name: leadLabel(row.sessions),
      email: row.to_email,
      version: row.version,
      dueAt,
      subject: row.subject ?? '',
      body: row.body ?? '',
      ...(row.limit_deferred ? { limitDeferred: true } : {}),
      ...(row.send_now_version === row.version ? { sendNow: true } : {}),
      ...(row.state === 'sending' ? { sending: true } : {}),
    };
    if (checking(row, row.sessions.prospect_email)) upcoming.push({ ...item, checking: true });
    else if (row.state === 'sending' && item.sendNow) upcoming.push(item);
    else if (row.state === 'planned' && dueAt !== null && now - dueAt <= LATE_MS)
      upcoming.push(item);
    else if (row.state === 'planned') needs.push({ ...item, reason: 'late' });
    else if (row.reason && !QUIET.has(row.reason)) needs.push({ ...item, reason: row.reason });
  }
  upcoming.sort(
    (a, b) =>
      Number(Boolean(a.checking)) - Number(Boolean(b.checking)) ||
      (a.dueAt ?? 0) - (b.dueAt ?? 0) ||
      a.name.localeCompare(b.name),
  );
  return { upcoming, needs };
}

export async function getAutopilotSettings(userId: string): Promise<AutopilotSettings | null> {
  const row = readOne(
    'autopilot settings read',
    await serviceClient()
      .from('autopilot_settings')
      .select('enabled, paused_at, bounce_paused, send_minute, approved_count')
      .eq('user_id', userId)
      .maybeSingle(),
  );
  return row
    ? {
        enabled: row.enabled,
        paused: row.paused_at !== null,
        bouncePaused: row.bounce_paused,
        sendMinute: row.send_minute,
        approvedCount: row.approved_count,
      }
    : null;
}

const SEND_FIELDS =
  'session_id, kind, state, reason, due_at, limit_deferred, send_now_version, version, subject, body, to_email, sessions!inner(prospect_name, prospect_company, linkedin_url, prospect_email, prospect_phone, prospect_submitted_phone)';

export async function listSends(userId: string, now: number) {
  // Read every page before sorting by due time. A newer hold must never hide a scheduled send.
  const rows: (Row & { id: string; created_at: string })[] = [];
  const pageSize = 500;
  for (;;) {
    let read = serviceClient()
      .from('autopilot_sends')
      .select('id,created_at,' + SEND_FIELDS)
      .eq('user_id', userId)
      .or(
        'state.in.(planned,held,failed),and(state.eq.sending,send_now_version.not.is.null),and(state.eq.stopped,reason.eq.bounced)',
      )
      .eq('sessions.user_id', userId)
      .eq('sessions.status', 'active')
      .is('sessions.erasure_requested_at', null)
      .order('id')
      .limit(pageSize);
    if (rows.length) read = read.gt('id', rows.at(-1)!.id);
    const page = readMany('autopilot sends read', await read.returns<typeof rows>());
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const sends = sortSends(rows, now);
  const byId = new Map(
    rows.filter(({ kind }) => kind === 'first').map((row) => [row.session_id, row.sessions]),
  );
  const candidates = sends.needs.filter(
    ({ kind, reason }) => kind === 'first' && reason === 'no_email',
  );
  for (let start = 0; start < candidates.length; start += 12) {
    await Promise.all(
      candidates.slice(start, start + 12).map(async (item) => {
        const session = byId.get(item.sessionId)!;
        const linkedin = await confirmedLinkedin({
          id: item.sessionId,
          linkedin_url: session.linkedin_url ?? null,
          prospect_name: session.prospect_name,
        });
        const phone =
          (phoneHref(session.prospect_phone) ? session.prospect_phone : null) ??
          session.prospect_submitted_phone;
        item.manualChannel = linkedin
          ? 'linkedin'
          : whatsappHref(phone)
            ? 'whatsapp'
            : phoneHref(phone)
              ? 'text'
              : undefined;
      }),
    );
  }
  return sends;
}

export async function plannedAutopilotSessions(userId: string, now: number): Promise<string[]> {
  const [settings, connection] = await Promise.all([
    getAutopilotSettings(userId),
    getConnection(userId),
  ]);
  if (!settings?.enabled) return [];
  const ids = new Set<string>();
  const pageSize = 500;
  let after: string | undefined;
  for (;;) {
    let read = serviceClient()
      .from('autopilot_sends')
      .select('id, session_id, state, due_at')
      .eq('user_id', userId)
      .in(
        'state',
        !settings.paused && connection?.status === 'connected'
          ? ['planned', 'sending']
          : ['sending'],
      )
      .order('id')
      .limit(pageSize);
    if (after) read = read.gt('id', after);
    const rows = readMany('autopilot plans read', await read);
    for (const row of rows) {
      if (row.state === 'sending' || (row.due_at && now - Date.parse(row.due_at) <= LATE_MS))
        ids.add(row.session_id);
    }
    if (rows.length < pageSize) return [...ids];
    after = rows.at(-1)!.id;
  }
}

export type Results = { sent: number; replied: number; booked: number };

/** Pure: of the people written to, how many replied or booked. Each person counts once. */
export function countResults(events: { session_id: string; kind: string }[]): Results | null {
  const people = (kind: string) =>
    new Set(events.filter((e) => e.kind === kind).map((e) => e.session_id));
  const sent = people('sent');
  if (!sent.size) return null;
  const among = (kind: string) => [...people(kind)].filter((id) => sent.has(id)).length;
  return { sent: sent.size, replied: among('replied'), booked: among('booked') };
}

const WEEK_MS = 7 * 86_400_000;

/** The last seven days. */
export async function getResults(userId: string, now: number): Promise<Results | null> {
  return countResults(
    readMany(
      'autopilot events read',
      await serviceClient()
        .from('autopilot_events')
        .select('session_id, kind')
        .eq('user_id', userId)
        .in('kind', ['sent', 'replied', 'booked'])
        .gte('created_at', new Date(now - WEEK_MS).toISOString())
        .limit(1000),
    ),
  );
}

export type SentItem = Pick<SendItem, 'sessionId' | 'kind' | 'name' | 'version'> & {
  sentAt: number;
  bounced: boolean;
};

export async function listSent(userId: string): Promise<SentItem[]> {
  const rows = readMany(
    'autopilot sent read',
    await serviceClient()
      .from('autopilot_sends')
      .select(
        'session_id, kind, version, sent_at, reason, sessions!inner(prospect_name, prospect_company, linkedin_url)',
      )
      .eq('user_id', userId)
      .eq('state', 'sent')
      .eq('sessions.user_id', userId)
      .eq('sessions.status', 'active')
      .is('sessions.erasure_requested_at', null)
      .order('sent_at', { ascending: false })
      .limit(50),
  );
  return rows.map((row) => ({
    sessionId: row.session_id,
    kind: row.kind as SendKind,
    version: row.version,
    name: leadLabel(row.sessions),
    sentAt: Date.parse(row.sent_at!),
    bounced: row.reason === 'bounced',
  }));
}

export type AutopilotView = {
  settings: AutopilotSettings;
  connection: Connection | null;
  upcoming: SendItem[];
  needs: NeedItem[];
  results: Results | null;
};

/** Null for a rep who never set Autopilot up. */
export async function loadAutopilot(userId: string, now: number): Promise<AutopilotView | null> {
  const settings = await getAutopilotSettings(userId);
  if (!settings) return null;
  const [connection, sends, results] = await Promise.all([
    getConnection(userId),
    listSends(userId, now),
    getResults(userId, now),
  ]);
  return { settings, connection, ...reallyGoing(sends, settings, connection), results };
}

/** Pure: nothing is shown as going out that the switch or the mailbox would hold back. */
export function reallyGoing(
  { upcoming, needs }: { upcoming: SendItem[]; needs: NeedItem[] },
  settings: Pick<AutopilotSettings, 'enabled' | 'paused'>,
  connection: Pick<Connection, 'status'> | null,
): { upcoming: SendItem[]; needs: NeedItem[] } {
  const checking = upcoming.filter((item) => item.checking);
  if (!settings.enabled || settings.paused) return { upcoming: checking, needs };
  if (connection?.status === 'connected') return { upcoming, needs };
  return {
    upcoming: checking,
    needs: [
      ...upcoming.filter((item) => !item.checking).map((item) => ({ ...item, reason: 'mailbox' })),
      ...needs,
    ],
  };
}

export type LeadSend = {
  kind: SendKind;
  state: string;
  reason: string | null;
  dueAt: number | null;
  sentAt: number | null;
  subject: string;
  body: string;
  version: number;
  email: string | null;
  sendNow?: boolean;
  bounceTarget?: Pick<SendItem, 'kind' | 'version'>;
};

/** The latest message of one lead. */
export async function leadSend(
  userId: string,
  sessionId: string,
  savedEmail?: string | null,
): Promise<LeadSend | null> {
  const rows = readMany(
    'autopilot lead read',
    await serviceClient()
      .from('autopilot_sends')
      .select(
        'kind, state, reason, due_at, sent_at, send_now_version, version, to_email, subject, body',
      )
      .eq('user_id', userId)
      .eq('session_id', sessionId),
  );
  const row = rows.find((r) => r.kind === 'nudge') ?? rows[0];
  const sent =
    rows.find((r) => r.kind === 'nudge' && r.state === 'sent') ??
    rows.find((r) => r.state === 'sent');
  return row
    ? {
        kind: row.kind as SendKind,
        state: row.state,
        reason:
          sent?.reason === 'bounced'
            ? 'bounced'
            : checking(row, savedEmail)
              ? 'checking'
              : row.reason,
        dueAt: row.due_at ? Date.parse(row.due_at) : null,
        sentAt: row.sent_at ? Date.parse(row.sent_at) : null,
        version: row.version,
        sendNow: row.send_now_version === row.version,
        email: row.to_email,
        subject: row.subject ?? '',
        body: row.body ?? '',
        bounceTarget:
          sent && sent.reason !== 'bounced'
            ? { kind: sent.kind as SendKind, version: sent.version }
            : undefined,
      }
    : null;
}
