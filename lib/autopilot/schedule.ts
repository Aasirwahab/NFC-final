/**
 * When a message goes: the rep's chosen wall-clock time, in the rep's zone. PURE.
 * The clock is worked out per day, so it stays 9:00 for them across a daylight-saving change.
 */

/** The rep sees what goes out at least this long before it does. */
export const PREVIEW_MS = 2 * 3_600_000;
/** A message this late is not sent into the afternoon: it gets a new slot and a new preview. */
export const LATE_MS = 3 * 3_600_000;
export const NUDGE_AFTER_DAYS = 3;

type Day = { year: number; month: number; day: number };

const safeZone = (zone: string | null | undefined): string => {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone ?? 'UTC' }).resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
};

function parts(at: number, zone: string): Day & { hour: number; minute: number } {
  const read: Record<string, number> = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at))
    if (type !== 'literal') read[type] = Number(value);
  return read as unknown as Day & { hour: number; minute: number };
}

/** The instant of a local wall-clock time. A time the clocks skip becomes the next one that exists. */
export function zonedInstant(day: Day, minuteOfDay: number, zoneName: string): number {
  const zone = safeZone(zoneName);
  const wall = Date.UTC(day.year, day.month - 1, day.day, 0, minuteOfDay);
  const offset = (at: number) => {
    const p = parts(at, zone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at;
  };
  // The offsets a day either side are the only two candidates around a change.
  const before = wall - offset(wall - 86_400_000);
  const after = wall - offset(wall + 86_400_000);
  const real = [before, after].filter((at) => at + offset(at) === wall);
  // Twice (clocks back): the first. Never (clocks forward): the old offset lands just after the gap.
  return real.length ? Math.min(...real) : before;
}

const calendarDate = ({ year, month, day }: Day, days = 0): number =>
  Date.UTC(year, month - 1, day + days);

const addDays = (day: Day, days: number): Day => {
  const at = new Date(calendarDate(day, days));
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
};

function allowedDay(day: Day): boolean {
  const weekday = new Date(calendarDate(day)).getUTCDay();
  return (
    weekday !== 0 &&
    weekday !== 6 &&
    !(day.month === 12 && (day.day === 25 || day.day === 26)) &&
    !(day.month === 1 && day.day === 1)
  );
}

export function allowedSendDay(at: number, zoneName: string | null | undefined): boolean {
  return allowedDay(parts(at, safeZone(zoneName)));
}

export function nudgeDayReached(now: number, sentAt: number, zoneName: string | null | undefined) {
  const zone = safeZone(zoneName);
  return calendarDate(parts(now, zone)) >= calendarDate(parts(sentAt, zone), NUDGE_AFTER_DAYS);
}

/** The first send time at least `leadMs` from now, and never before `notBefore`'s local day. */
export function nextSlot(
  now: number,
  sendMinute: number,
  zoneName: string | null | undefined,
  leadMs: number = PREVIEW_MS,
  notBefore?: { at: number; days: number },
): number {
  const zone = safeZone(zoneName);
  let day = parts(now, zone) as Day;
  if (notBefore) {
    const floor = addDays(parts(notBefore.at, zone), notBefore.days);
    if (calendarDate(floor) > calendarDate(day)) day = floor;
  }
  for (;;) {
    const slot = zonedInstant(day, sendMinute, zone);
    if (slot >= now + leadMs && allowedDay(day)) return slot;
    day = addDays(day, 1);
  }
}
