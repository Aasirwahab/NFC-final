import { leadLabel } from '@/lib/domain/lead-label';
import { activeBoardEvent, type LeadGroup } from '@/lib/rep/board';
import { eventPhase } from '@/lib/rep/events';

/** live: an event is on or starts tomorrow; over: its registration window is still open; quiet: no event. */
export type TodayMode = 'live' | 'over' | 'quiet';

export type TodayLead = {
  id: string;
  eventId: string;
  group: LeadGroup | null;
  /** An open ask, whatever group the lead is in (a booked lead can still ask for you). */
  asked?: boolean;
  askedAt: number;
  registeredAt: number;
  /** The prospect has tapped the card (first_viewed_at is set). */
  opened?: boolean;
  dropped?: boolean;
};

/**
 * Splits leads for the Today sub-tabs. Unopened means the prospect never tapped the card and has
 * not asked for the rep, so a lead with an open ask always stays in Active.
 */
export function splitOpened<T extends TodayLead>(leads: T[]): { active: T[]; unopened: T[] } {
  const unopened = leads.filter((lead) => !lead.opened && !lead.asked);
  const hidden = new Set(unopened);
  return { active: leads.filter((lead) => !hidden.has(lead)), unopened };
}

/** Opens on Not opened when Active is empty but fresh leads wait there, so Today never looks empty. */
export function defaultTodayTab(activeCount: number, unopenedCount: number): 'active' | 'unopened' {
  return activeCount === 0 && unopenedCount > 0 ? 'unopened' : 'active';
}

export const JUST_MET_LIMIT = 3;
export const THIS_WEEK_LIMIT = 3;
const WEEK_MS = 7 * 86_400_000;

export function todayMode<T extends { name: string; event_date: string | null }>(
  events: T[],
  today: string,
): { mode: TodayMode; event?: T } {
  const event = activeBoardEvent(events, today);
  if (!event) return { mode: 'quiet' };
  return { mode: eventPhase(event.event_date, today) === 'Follow-up' ? 'over' : 'live', event };
}

/**
 * What Today shows. Reply now and Needs you always lead; the third list depends on the mode.
 * `isToday` says whether a lead was registered today in the rep's timezone.
 */
export function todaySections<T extends TodayLead>(
  leads: T[],
  {
    mode,
    eventId,
    now,
    isToday,
  }: {
    mode: TodayMode;
    eventId?: string;
    now: number;
    isToday: (lead: T) => boolean;
  },
) {
  const latest = [...leads].sort((a, b) => b.registeredAt - a.registeredAt);
  const replyNow = leads
    .filter((lead) => lead.asked || (!lead.dropped && lead.group === 'reply-now'))
    .sort((a, b) => (a.askedAt === b.askedAt ? 0 : a.askedAt < b.askedAt ? -1 : 1));
  const needsYou = leads
    .filter((lead) => lead.group === 'needs-you' && !lead.asked && !lead.dropped)
    .sort(todayWorkOrder);
  const shownAbove = new Set([...replyNow, ...needsYou].map((lead) => lead.id));
  const eventLeads = mode === 'quiet' ? [] : latest.filter((lead) => lead.eventId === eventId);
  const justMet =
    mode === 'live' ? eventLeads.filter((lead) => isToday(lead) && !shownAbove.has(lead.id)) : [];
  const thisWeek =
    mode === 'quiet'
      ? latest.filter((lead) => now - lead.registeredAt <= WEEK_MS && !shownAbove.has(lead.id))
      : [];
  return {
    replyNow,
    needsYou,
    metCount: eventLeads.length,
    justMet: { shown: justMet.slice(0, JUST_MET_LIMIT), total: justMet.length },
    thisWeek: { shown: thisWeek.slice(0, THIS_WEEK_LIMIT), total: thisWeek.length },
    allClear: !replyNow.length && !needsYou.length,
  };
}

/** A "Remind me" item from the follow-up composer (in-app only). */
export type DueReminder = {
  session_id: string;
  due_at: string;
  channel: string;
  draft_version_id: string;
};

export type DueFollowup = {
  sessionId: string;
  versionId: string;
  name: string;
  channel: string;
  dueAt: number;
};

/**
 * The composer's reminders that are due now, oldest first, for leads on this rep's board.
 * A reminder for a lead not on the board (removed, voided) is not shown.
 */
export function dueFollowups(
  reminders: DueReminder[],
  leads: { id: string; prospect_name: string | null; prospect_company?: string | null }[],
  now: number,
): DueFollowup[] {
  const names = new Map(leads.map((lead) => [lead.id, leadLabel(lead)]));
  return reminders
    .map((r) => ({
      sessionId: r.session_id,
      versionId: r.draft_version_id,
      channel: r.channel,
      dueAt: Date.parse(r.due_at),
    }))
    .filter((r) => names.has(r.sessionId) && Number.isFinite(r.dueAt) && r.dueAt <= now)
    .sort((a, b) => a.dueAt - b.dueAt)
    .map((r) => ({ ...r, name: names.get(r.sessionId)! }));
}

export function todayWorkOrder(a: Pick<TodayLead, 'opened' | 'registeredAt' | 'id'>, b: typeof a) {
  const timestamp = (lead: typeof a) =>
    Number.isFinite(lead.registeredAt) ? lead.registeredAt : -Infinity;
  return (
    Number(Boolean(b.opened)) - Number(Boolean(a.opened)) ||
    timestamp(b) - timestamp(a) ||
    a.id.localeCompare(b.id)
  );
}

type QueueReason = 'reply' | 'due' | 'needs' | 'recovery';
const queuePriority: QueueReason[] = ['reply', 'due', 'recovery', 'needs'];

export function todayQueue(groups: Record<QueueReason, readonly { id: string }[]>) {
  const assigned = new Map<string, QueueReason>();
  let next: { id: string; reason: QueueReason } | undefined;
  for (const reason of queuePriority) {
    for (const { id } of groups[reason]) {
      next ??= { id, reason };
      if (!assigned.has(id)) assigned.set(id, reason);
    }
  }
  return { count: assigned.size, next, assigned };
}
