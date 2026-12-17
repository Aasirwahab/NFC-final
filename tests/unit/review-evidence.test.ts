import { describe, expect, it, vi } from 'vitest';
import { reviewEvidence } from '@/lib/enrich/review-evidence';

const passed = { pass: true, failures: [], words: 70 };
describe('evidence review', () => {
  it('rejects an explicit unsupported verdict', async () => {
    const review = vi.fn().mockResolvedValue(false);
    expect((await reviewEvidence(passed, review, vi.fn())).pass).toBe(false);
    expect(review).toHaveBeenCalledTimes(1);
  });
  it('retries a provider error and respects the verdict', async () => {
    const review = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(false);
    expect((await reviewEvidence(passed, review, vi.fn())).pass).toBe(false);
    expect(review).toHaveBeenCalledTimes(2);
  });
  it('falls back to the deterministic result after two provider errors', async () => {
    const review = vi.fn().mockRejectedValue(new Error());
    const unavailable = vi.fn();
    expect(await reviewEvidence(passed, review, unavailable)).toEqual(passed);
    expect(review).toHaveBeenCalledTimes(2);
    expect(unavailable).toHaveBeenCalledOnce();
  });
});
