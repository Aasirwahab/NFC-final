/** The stand cost a manager types: what may be typed and how it is shown. PURE, and small enough for the browser. */

export function money(amount: number, currency: string): string {
  const format = new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    // Whole amounts stay short; a small one keeps its pence.
    ...(amount >= 100 || Number.isInteger(amount) ? { maximumFractionDigits: 0 } : {}),
  });
  // Something is never shown as nothing: "<£0.01".
  const smallest = 10 ** -(format.resolvedOptions().maximumFractionDigits ?? 0);
  return amount > 0 && amount < smallest ? `<${format.format(smallest)}` : format.format(amount);
}

export const CURRENCIES = [
  'GBP',
  'EUR',
  'USD',
  'AED',
  'AUD',
  'BRL',
  'CAD',
  'CHF',
  'CNY',
  'DKK',
  'HKD',
  'INR',
  'JPY',
  'MXN',
  'NOK',
  'NZD',
  'PLN',
  'SAR',
  'SEK',
  'SGD',
  'ZAR',
] as const;

/** "12500", "12,500" or "12500,50" as a number; null when blank; undefined when it is not an amount. */
export function parseCost(raw: string): number | null | undefined {
  const value = raw.trim().replace(/\s/g, '');
  if (!value) return null;
  const plain = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(value)
    ? value.replaceAll(',', '')
    : /^\d+([.,]\d{1,2})?$/.test(value)
      ? value.replace(',', '.')
      : null;
  const amount = plain === null ? NaN : Number(plain);
  return amount > 0 && amount < 1e9 ? amount : undefined;
}
