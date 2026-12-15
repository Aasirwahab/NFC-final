import { expect, it } from 'vitest';
import { craftingStep } from '@/lib/domain/crafting-steps';

it('moves the step line on with elapsed time', () => {
  expect(craftingStep(0)).toBe('Reading what you shared');
  expect(craftingStep(24_999)).toBe('Reading what you shared');
  expect(craftingStep(25_000)).toBe('Looking at what matters for you');
  expect(craftingStep(60_000)).toBe('Writing it up');
  expect(craftingStep(500_000)).toBe('Nearly there');
});
