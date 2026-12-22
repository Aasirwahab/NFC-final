export const OFFLINE_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
export const OFFLINE_OWNER_HEADER = 'x-insignar-offline-owner';

export function syncRetryDelay(attempts: number, random: () => number = Math.random) {
  const delay = Math.min(30_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 6), 15 * 60_000);
  return delay * (0.75 + random() * 0.5);
}
