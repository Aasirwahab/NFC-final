/** Statuses that mean the pitch is still being written: the screen must re-read until it lands. */
const WRITING = new Set(['queued', 'processing']);

export const isPitchWriting = (status: string) => WRITING.has(status);

export const PITCH_REFRESH_EVERY_MS = 4_000;
/** A job restarted by an edit can run a few minutes; past this the rep can reload by hand. */
export const PITCH_REFRESH_FOR_MS = 5 * 60_000;

/**
 * While the pitch is being written, calls `refresh` (router.refresh) on an interval so the
 * status and body appear without a manual reload. Returns the cleanup for useEffect.
 */
export function startPitchRefresh(status: string, refresh: () => void): () => void {
  if (!WRITING.has(status)) return () => {};
  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - started > PITCH_REFRESH_FOR_MS) return clearInterval(timer);
    refresh();
  }, PITCH_REFRESH_EVERY_MS);
  return () => clearInterval(timer);
}
