import { env } from '@/lib/env';
import { alert } from '@/lib/alert';

const ALERT_STATUSES = new Set([401, 402, 403, 429]);
const ALERT_THROTTLE_MS = 3_600_000;
const lastAlert = new Map<string, number>();

/** Test hook: clear the process-local provider alert throttle. */
export function resetAiProviderAlerts(): void {
  lastAlert.clear();
}

function statusOf(error: unknown): number | null {
  const value = error as {
    statusCode?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };
  for (const status of [value?.statusCode, value?.status, value?.response?.status]) {
    if (typeof status === 'number') return status;
  }
  return null;
}

/** Report only provider status metadata; never include messages, inputs, or response bodies. */
export function reportAiProviderFailure(
  error: unknown,
  model: string,
  provider = env.MODEL_PROVIDER ?? 'gateway',
): void {
  const status = statusOf(error);
  if (status === null || (!ALERT_STATUSES.has(status) && status < 500)) return;
  const reason =
    status === 401 || status === 403
      ? 'auth'
      : status === 402
        ? 'quota'
        : status === 429
          ? 'rate_limited'
          : 'server_error';
  const key = `${provider}:${model}:${reason}`;
  const now = Date.now();
  if (now - (lastAlert.get(key) ?? -Infinity) < ALERT_THROTTLE_MS) return;
  lastAlert.set(key, now);
  alert('ai_provider_unavailable', { provider, model, status, reason });
}
