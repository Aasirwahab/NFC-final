/**
 * Wait before the next status read, by how long the page has been polling: a fresh page
 * asks often, a long wait asks less. `steps` are [from elapsed ms, delay ms], ascending.
 */
export function pollDelay(
  elapsedMs: number,
  steps: readonly (readonly [number, number])[],
): number {
  let delay = steps[0]![1];
  for (const [from, ms] of steps) if (elapsedMs >= from) delay = ms;
  return delay;
}
