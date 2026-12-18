import type { GateResult } from './gate';

/** Provider outages are retried once; an explicit unsupported verdict remains a rejection. */
export async function reviewEvidence(
  result: GateResult,
  review: () => Promise<boolean>,
  unavailable: () => void,
): Promise<GateResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!(await review())) {
        return {
          ...result,
          pass: false,
          failures: [
            ...result.failures,
            {
              check: 'invented_detail',
              detail: 'the evidence review found an unsupported assertion',
            },
          ],
        };
      }
      return result;
    } catch {
      if (attempt === 1) unavailable();
    }
  }
  return result;
}
