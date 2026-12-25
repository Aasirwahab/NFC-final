/**
 * How the prospect page adapts to when it is opened and what happened before.
 * Fixed rules, no AI. Copy never says or hints that a visit was seen.
 */
export type MomentInput = {
  now: Date;
  /** The visitor's zone, else the rep's. Null: nothing is said about time. */
  zone: string | null;
  /** Where they met: the rep's zone, when known. */
  metZone: string | null;
  registeredAt: string | null;
  /** events.event_date (YYYY-MM-DD). */
  eventDate: string | null;
  firstViewedAt: string | null;
  hasBooking: boolean;
  bookingOpened: boolean;
  booked: boolean;
  /** An open "message me" ask: the page already says so, so it does not push the calendar. */
  asked: boolean;
  /** The rep closed this lead, or the prospect already replied. */
  closed: boolean;
};

export type Moment = {
  greeting: 'Good morning' | 'Good afternoon' | 'Good evening' | null;
  /** When they met, only when the event's date agrees with when the lead was saved. */
  met: 'tonight' | 'today' | 'last night' | 'yesterday' | null;
  nudge: 'book' | 'back' | null;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BACK_AFTER = 2 * DAY;

/** The first usable zone. 'UTC' is the profile default, so on its own it proves nothing. */
export function pickZone(visitor: string | null | undefined, rep: string | null | undefined) {
  for (const zone of [visitor, rep === 'UTC' ? null : rep]) {
    if (!zone) continue;
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: zone });
      return zone;
    } catch {}
  }
  return null;
}

function local(at: number, timeZone: string): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { day: Date.UTC(part('year'), part('month') - 1, part('day')) / DAY, hour: part('hour') };
}

export function pageMoment(input: MomentInput): Moment {
  const now = input.now.getTime();
  const nudge = nudgeFor(input, now);
  if (!input.zone) return { greeting: null, met: null, nudge };

  const { hour } = local(now, input.zone);
  const greeting =
    hour >= 4 && hour < 12
      ? 'Good morning'
      : hour >= 12 && hour < 17
        ? 'Good afternoon'
        : 'Good evening';
  return { greeting, met: metWhen(input, now, hour), nudge };
}

function metWhen(
  { registeredAt, eventDate, zone: visitor, metZone }: MomentInput,
  now: number,
  hour: number,
): Moment['met'] {
  const zone = metZone ?? visitor;
  // Someone on another clock has their own "last night".
  if (!zone || local(now, zone).hour !== hour) return null;
  const saved = Date.parse(registeredAt ?? '');
  const event = /^\d{4}-\d{2}-\d{2}$/.test(eventDate ?? '') ? Date.parse(eventDate!) / DAY : NaN;
  if (!Number.isFinite(saved) || !Number.isFinite(event)) return null;
  // A night out runs past midnight, so a day here starts at 4am. A lead typed in on
  // another day than the event says nothing about when they met.
  if (local(saved - 4 * HOUR, zone).day !== event) return null;
  const savedHour = local(saved, zone).hour;
  const late = savedHour >= 17 || savedHour < 4;
  const days = local(now - 4 * HOUR, zone).day - event;
  if (days === 0) return late && (hour >= 17 || hour < 4) ? 'tonight' : 'today';
  if (days === 1) return late ? 'last night' : 'yesterday';
  return null;
}

function nudgeFor(input: MomentInput, now: number): Moment['nudge'] {
  if (input.booked || input.asked || input.closed) return null;
  if (input.bookingOpened && input.hasBooking) return 'book';
  const first = Date.parse(input.firstViewedAt ?? '');
  return Number.isFinite(first) && now - first >= BACK_AFTER ? 'back' : null;
}
