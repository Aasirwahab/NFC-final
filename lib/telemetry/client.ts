import { startTimer } from './timer';
import type { ClientTiming } from './schema';

export function browserTiming(enabled: boolean, journey: ClientTiming['journey']) {
  if (!enabled) return;
  const timer = startTimer();

  return {
    step: timer.step,
    endStep: timer.endStep,
    finish(outcome: ClientTiming['outcome']) {
      try {
        const timing = timer.finish();
        if (!timing) return;
        navigator.sendBeacon(
          '/api/telemetry/timing',
          new Blob([JSON.stringify({ journey, ...timing, outcome })], { type: 'application/json' }),
        );
      } catch {
        // Timing never gets in the way of a scan or save.
      }
    },
  };
}
