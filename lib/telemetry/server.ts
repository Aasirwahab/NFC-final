import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '@/lib/env';
import { startTimer } from './timer';
import type { ClientTiming } from './schema';

const journeys = ['scan', 'speech', 'save', 'linkedin_lookup'] as const;
type Journey = (typeof journeys)[number];
type RequestTimer = Pick<ReturnType<typeof startTimer>, 'step' | 'endStep'> & {
  model(id: string): void;
  providerCalls(count: number): void;
};

const requestTimers = new AsyncLocalStorage<RequestTimer>();

export function logClientTiming(timing: ClientTiming) {
  writeTiming({ ...timing, source: 'client' });
}

function writeTiming(
  timing:
    | (ClientTiming & { source: 'client' })
    | {
        journey: Journey;
        steps: Record<string, number>;
        total: number;
        outcome: number | 'error';
        model?: string;
        providerCalls?: number;
      },
) {
  try {
    console.log(JSON.stringify({ event: 'timing', ...timing }));
  } catch {
    // Timing is best effort.
  }
}

export async function withTiming(
  enabled: boolean,
  journey: Journey,
  work: (timer?: RequestTimer) => Promise<Response>,
  clock?: () => number,
): Promise<Response> {
  if (!enabled || !journeys.includes(journey)) return work();
  const timer = startTimer(clock);
  let model: string | undefined;
  let providerCalls: number | undefined;
  let response: Response | undefined;
  try {
    response = await work({
      step: timer.step,
      endStep: timer.endStep,
      // Callers supply configured model ids only.
      model(id) {
        if (typeof id === 'string' && /^[\w.-]+\/[\w.:-]+$/.test(id) && id.length <= 120)
          model = id;
      },
      providerCalls(count) {
        if (Number.isSafeInteger(count) && count >= 0) providerCalls = count;
      },
    });
    return response;
  } finally {
    try {
      const result = timer.finish();
      const status = response?.status;
      const outcome = status !== undefined && Number.isFinite(status) ? status : 'error';
      if (result) writeTiming({ journey, ...result, outcome, model, providerCalls });
    } catch {
      // Preserve the response or error even if timing fails.
    }
  }
}

export function requestTiming() {
  const timer = requestTimers.getStore();
  timer?.endStep();
  return timer;
}

export function timed<Args extends unknown[]>(
  journey: Journey,
  handler: (...args: Args) => Promise<Response>,
) {
  return (...args: Args) =>
    withTiming(env.TIMINGS_ENABLED, journey, (timer) => {
      if (!timer) return handler(...args);
      timer.step('auth');
      return requestTimers.run(timer, handler, ...args);
    });
}
