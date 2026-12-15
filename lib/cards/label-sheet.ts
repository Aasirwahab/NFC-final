/**
 * Blick RS236511 label sheet (A4, 65 labels, 5 columns x 13 rows, 38.1 x 21.2 mm each).
 * Pitch matches the standard 38.1 x 21.2 mm 65-up layout: 4.7 mm left margin, 2.5 mm gap
 * between columns, 10.7 mm top margin, no gap between rows. Always print a calibration
 * page first and hold it against a real sheet; adjust OFFSET if it is out.
 */
export const BLICK = {
  pageWidth: 210,
  pageHeight: 297,
  columns: 5,
  rows: 13,
  labelWidth: 38.1,
  labelHeight: 21.2,
  marginLeft: 4.7,
  marginTop: 10.7,
  columnGap: 2.5,
  rowGap: 0,
} as const;

export const LABELS_PER_SHEET = BLICK.columns * BLICK.rows;

export type LabelBox = { sheet: number; left: number; top: number };

/** Position in mm of the nth label (0-based), filling left to right, top to bottom. */
export function labelBox(index: number, offsetX = 0, offsetY = 0): LabelBox {
  const sheet = Math.floor(index / LABELS_PER_SHEET);
  const slot = index % LABELS_PER_SHEET;
  const col = slot % BLICK.columns;
  const row = Math.floor(slot / BLICK.columns);
  return {
    sheet,
    left: round(BLICK.marginLeft + offsetX + col * (BLICK.labelWidth + BLICK.columnGap)),
    top: round(BLICK.marginTop + offsetY + row * (BLICK.labelHeight + BLICK.rowGap)),
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function sheetCount(labels: number): number {
  return Math.max(1, Math.ceil(labels / LABELS_PER_SHEET));
}
