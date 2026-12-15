/**
 * Any phone number of 7-15 digits (optional leading +; spaces, dashes, dots and
 * brackets allowed). 00 becomes +. A UK-shaped national number (0 plus 10 digits)
 * becomes +44; any other number is kept as its bare digits: the country is unknown
 * (a French 06 12 34 56 78 must not turn into a +44 number).
 */
export function normalisePhone(value: string): string | null {
  const text = value.trim();
  if (!/^\+?[\d\s().-]+$/.test(text)) return null;
  let digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) digits = `+${digits}`;
  else if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  else if (/^0\d{10}$/.test(digits)) digits = `+44${digits.slice(1)}`;
  digits = digits.replace(/^\+440/, '+44'); // "+44 (0)20 ..."
  const count = digits.replace(/\D/g, '').length;
  return count >= 7 && count <= 15 ? digits : null;
}
