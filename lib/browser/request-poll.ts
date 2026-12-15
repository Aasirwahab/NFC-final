import { apiGet } from '@/lib/http/client';

type PollOptions = {
  /** Wait between reads. Default 8s. */
  intervalMs?: number;
  /** Read once straight away (default). The rep screens pass false: the server already rendered it. */
  immediate?: boolean;
  /** Stretch the wait by this factor after each unchanged read, up to maxMs. Default: never. */
  backoff?: number;
  maxMs?: number;
};

/**
 * Single-flight reads. A hidden tab spends no request budget: it waits, and reads once the
 * tab is visible again if a full interval has passed since the last read.
 */
export function pollRequests<T>(
  path: string,
  onValue: (value: T) => void,
  { intervalMs = 8000, immediate = true, backoff = 1, maxMs = intervalMs }: PollOptions = {},
): () => void {
  let stopped = false;
  let pending = false;
  let wait = intervalMs;
  let last = immediate ? 0 : Date.now();
  let previous: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void check(), wait);
  };
  const check = async () => {
    if (stopped) return;
    if (pending || document.visibilityState === 'hidden') return schedule();
    pending = true;
    try {
      const value = await apiGet<T>(path);
      if (!stopped) {
        const key = JSON.stringify(value);
        wait = key === previous ? Math.min(wait * backoff, maxMs) : intervalMs;
        previous = key;
        onValue(value);
      }
    } catch {
      // Keep the last confirmed state when offline; retry on the next visible tick.
    } finally {
      pending = false;
      last = Date.now();
      if (!stopped) schedule();
    }
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - last >= intervalMs) void check();
  };
  document.addEventListener('visibilitychange', onVisible);
  if (immediate) void check();
  else schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
