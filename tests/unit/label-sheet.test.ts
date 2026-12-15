import { describe, expect, it } from 'vitest';
import { BLICK, LABELS_PER_SHEET, labelBox, sheetCount } from '@/lib/cards/label-sheet';

describe('Blick RS236511 label sheet', () => {
  it('has 65 labels per sheet', () => {
    expect(LABELS_PER_SHEET).toBe(65);
  });

  it('puts the first label at the sheet margins', () => {
    expect(labelBox(0)).toEqual({ sheet: 0, left: 4.7, top: 10.7 });
  });

  it('fills left to right then down', () => {
    expect(labelBox(1).left).toBeCloseTo(4.7 + 38.1 + 2.5);
    expect(labelBox(5)).toEqual({ sheet: 0, left: 4.7, top: 31.9 });
  });

  it('starts a new sheet after 65 labels', () => {
    expect(labelBox(65)).toEqual({ sheet: 1, left: 4.7, top: 10.7 });
    expect(sheetCount(65)).toBe(1);
    expect(sheetCount(66)).toBe(2);
    expect(sheetCount(0)).toBe(1);
  });

  it('keeps every label on the A4 page', () => {
    for (let i = 0; i < LABELS_PER_SHEET; i++) {
      const b = labelBox(i);
      expect(b.left + BLICK.labelWidth).toBeLessThanOrEqual(BLICK.pageWidth);
      expect(b.top + BLICK.labelHeight).toBeLessThanOrEqual(BLICK.pageHeight);
    }
  });

  it('applies a print offset', () => {
    expect(labelBox(0, 1, -0.5)).toEqual({ sheet: 0, left: 5.7, top: 10.2 });
  });
});
