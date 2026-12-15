/**
 * After Cal.com reports a booking, our webhook may land a moment later than the embed's
 * success event. The page re-reads the server a few times (now, then twice more over about
 * ten seconds) and stops as soon as the server shows the booking. PURE.
 */
export const BOOKING_REFRESH_DELAYS_MS = [0, 3_000, 10_000] as const;

/** Run `refresh` on each delay; returns a cancel function. Stops early via `isBooked`. */
export function scheduleBookingRefresh(
  refresh: () => void,
  isBooked: () => boolean,
  delays: readonly number[] = BOOKING_REFRESH_DELAYS_MS,
): () => void {
  const timers = delays.map((ms) =>
    setTimeout(() => {
      if (!isBooked()) refresh();
    }, ms),
  );
  return () => timers.forEach(clearTimeout);
}
