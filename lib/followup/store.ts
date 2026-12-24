import 'server-only';
import { serviceClient } from '@/lib/db/service';
import type { RequestSnapshot } from '@/lib/domain/prospect-requests-view';
import type { ComposerChannel } from './composer';

/**
 * Reads and writes for the follow-up composer. Each write uses one RPC that checks the lead
 * is this rep's, active and not pending removal.
 * Reads run as the service role, always filtered to a session the caller already owns.
 */

export type StoredVersion = {
  id: string;
  channel: ComposerChannel;
  origin: 'ai' | 'own';
  body: string;
  subject: string | null;
  createdAt: string;
};

export type FollowupEventKind =
  'handed_off' | 'not_sent' | 'marked_sent' | 'marked_replied' | 'marked_booked';

export type HistoryItem = { kind: FollowupEventKind; channel: ComposerChannel | null; at: string };

export type ComposerState = {
  /** The latest version per channel. */
  latest: Partial<Record<ComposerChannel, StoredVersion>>;
  /** A hand-off with no answer yet: "Did you send it?" stays until answered. */
  pending: { handoffId: string; versionId: string; channel: ComposerChannel; at: string } | null;
  reminder: {
    dueAt: string;
    timezone: string;
    channel: ComposerChannel;
    versionId: string;
    preview: string;
  } | null;
  history: HistoryItem[];
};

const asChannel = (c: string | null) =>
  c === 'email' || c === 'whatsapp' || c === 'sms' || c === 'linkedin' ? c : null;

/** Pure: the unanswered hand-off is the newest of handed_off / not_sent / marked_sent, if it is a hand-off. */
export function pendingHandoff(
  events: {
    id: string;
    kind: string;
    draft_version_id: string | null;
    channel: string | null;
    created_at: string;
  }[],
): ComposerState['pending'] {
  const last = events.find((e) => ['handed_off', 'not_sent', 'marked_sent'].includes(e.kind));
  const channel = asChannel(last?.channel ?? null);
  return last?.kind === 'handed_off' && last.draft_version_id && channel
    ? { handoffId: last.id, versionId: last.draft_version_id, channel, at: last.created_at }
    : null;
}

export async function loadComposerState(sessionId: string): Promise<ComposerState> {
  const db = serviceClient();
  const [versions, events, reminders] = await Promise.all([
    db
      .from('followup_draft_versions')
      .select('id, channel, origin, body, subject, created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('followup_events')
      .select('id, kind, draft_version_id, channel, created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(50),
    db
      .from('followup_reminders')
      .select('due_at, timezone, channel, draft_version_id')
      .eq('session_id', sessionId)
      .eq('status', 'pending')
      .limit(1),
  ]);
  for (const r of [versions, events, reminders])
    if (r.error) throw new Error(`composer state read failed: ${r.error.message}`);

  const latest: ComposerState['latest'] = {};
  for (const v of versions.data ?? []) {
    const channel = asChannel(v.channel);
    if (!channel || latest[channel]) continue;
    latest[channel] = {
      id: v.id,
      channel,
      origin: v.origin === 'own' ? 'own' : 'ai',
      body: v.body,
      subject: v.subject,
      createdAt: v.created_at,
    };
  }
  const r = reminders.data?.[0];
  const pinned = r ? (versions.data ?? []).find((v) => v.id === r.draft_version_id) : undefined;
  const reminderChannel = asChannel(r?.channel ?? null);
  return {
    latest,
    pending: pendingHandoff(events.data ?? []),
    reminder:
      r && reminderChannel
        ? {
            dueAt: r.due_at,
            timezone: r.timezone,
            channel: reminderChannel,
            versionId: r.draft_version_id,
            preview: (pinned?.body ?? '').replace(/\s+/g, ' ').slice(0, 90),
          }
        : null,
    history: (events.data ?? [])
      .filter((e) => e.kind !== 'handed_off' && e.kind !== 'not_sent')
      .map((e) => ({
        kind: e.kind as FollowupEventKind,
        channel: asChannel(e.channel),
        at: e.created_at,
      })),
  };
}

export async function readVersion(sessionId: string, versionId: string) {
  const { data, error } = await serviceClient()
    .from('followup_draft_versions')
    .select('id, channel, origin, body, subject, gate_status')
    .eq('session_id', sessionId)
    .eq('id', versionId)
    .maybeSingle();
  if (error) throw new Error(`version read failed: ${error.message}`);
  return data;
}

export async function undoReplied(sessionId: string, userId: string): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('sessions')
    .update({ followup_outcome: null })
    .eq('id', sessionId)
    .eq('user_id', userId)
    .eq('status', 'active')
    .is('erasure_requested_at', null)
    .eq('followup_outcome', 'replied')
    .select('id')
    .maybeSingle();
  if (error) throw new Error(`undo replied failed: ${error.message}`);
  return !!data;
}

export async function saveVersion(args: {
  sessionId: string;
  userId: string;
  channel: ComposerChannel;
  origin: 'ai' | 'own';
  body: string;
  subject: string | null;
  modelSafe?: boolean;
}): Promise<string | null> {
  const { data, error } = await serviceClient().rpc('followup_save_version', {
    p_session_id: args.sessionId,
    p_user_id: args.userId,
    p_channel: args.channel,
    p_origin: args.origin,
    p_body: args.body,
    p_subject: args.subject ?? '',
    p_gate_status: args.modelSafe ? 'model_safe' : args.origin === 'ai' ? 'passed' : 'unchecked',
  });
  if (error) throw new Error(`followup_save_version failed: ${error.message}`);
  return data;
}

export async function recordEvent(
  sessionId: string,
  userId: string,
  kind: FollowupEventKind,
  versionId: string | null,
  handoffId: string | null = null,
): Promise<string | null | 'closed'> {
  const { data, error } = await serviceClient().rpc('followup_record', {
    p_session_id: sessionId,
    p_user_id: userId,
    p_kind: kind,
    p_version_id: versionId,
    ...(handoffId ? { p_handoff_id: handoffId } : {}),
  });
  if (error?.message?.includes('followup_closed')) return 'closed';
  if (error) throw new Error(`followup_record failed: ${error.message}`);
  return data;
}

export async function recordHandoff(
  sessionId: string,
  userId: string,
  versionId: string,
  ask: RequestSnapshot | null,
): Promise<string | null> {
  const { data, error } = await serviceClient().rpc('followup_record_handoff', {
    p_session_id: sessionId,
    p_user_id: userId,
    p_version_id: versionId,
    p_ask_id: ask?.id ?? null,
    p_ask_channel: ask?.channel ?? null,
    p_ask_contact: ask?.contact ?? null,
  });
  if (error?.message === 'ask_changed') return 'ask_changed';
  if (error?.message === 'followup_closed') return 'closed';
  if (error) throw new Error(`followup_record_handoff failed: ${error.message}`);
  return data;
}

/** The recheck right before a hand-off: 'open', 'closed' (replied, opted out or booked), or null (not the rep's live lead). */
export async function handoffOpen(
  sessionId: string,
  userId: string,
): Promise<'open' | 'closed' | null> {
  const { data, error } = await serviceClient().rpc('followup_handoff_open', {
    p_session_id: sessionId,
    p_user_id: userId,
  });
  if (error) throw new Error(`followup_handoff_open failed: ${error.message}`);
  return data === 'open' || data === 'closed' ? data : null;
}

/** 'closed' when the lead already replied, opted out or booked. */
export async function setReminder(args: {
  sessionId: string;
  userId: string;
  versionId: string;
  dueAt: string;
  timezone: string;
}): Promise<string | null | 'closed'> {
  const { data, error } = await serviceClient().rpc('followup_set_reminder', {
    p_session_id: args.sessionId,
    p_user_id: args.userId,
    p_version_id: args.versionId,
    p_due_at: args.dueAt,
    p_timezone: args.timezone,
  });
  if (error?.message?.includes('followup_closed')) return 'closed';
  if (error) throw new Error(`followup_set_reminder failed: ${error.message}`);
  return data;
}

export async function cancelReminder(sessionId: string, userId: string): Promise<boolean> {
  const { data, error } = await serviceClient().rpc('followup_cancel_reminder', {
    p_session_id: sessionId,
    p_user_id: userId,
  });
  if (error) throw new Error(`followup_cancel_reminder failed: ${error.message}`);
  return Boolean(data);
}

/** Today: this rep's reminders that are due, oldest first. */
export async function dueReminders(userId: string, now: Date) {
  const { data, error } = await serviceClient()
    .from('followup_reminders')
    .select('session_id, due_at, channel, draft_version_id')
    .eq('user_id', userId)
    .eq('status', 'pending')
    .lte('due_at', now.toISOString())
    .order('due_at')
    .limit(20);
  if (error) throw new Error(`due reminders read failed: ${error.message}`);
  return data ?? [];
}
