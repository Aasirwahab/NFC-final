/**
 * The calm progress line on the crafting page. A pitch can take up to two minutes, so
 * the line moves on as time passes; it never claims a percentage. PURE.
 */
export const CRAFTING_STEPS = [
  { from: 0, text: 'Reading what you shared' },
  { from: 25_000, text: 'Looking at what matters for you' },
  { from: 60_000, text: 'Writing it up' },
  { from: 90_000, text: 'Nearly there' },
] as const;

export function craftingStep(elapsedMs: number): string {
  let text: string = CRAFTING_STEPS[0].text;
  for (const step of CRAFTING_STEPS) if (elapsedMs >= step.from) text = step.text;
  return text;
}
