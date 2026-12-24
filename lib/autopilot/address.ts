/** Addresses Autopilot can send to without a display name or address literal. */
export function emailDomain(email: string): string | null {
  const [local, domain, extra] = email.split('@');
  if (
    extra !== undefined ||
    !local ||
    local.length > 64 ||
    !domain ||
    email.length > 254 ||
    !/^[a-z0-9_+.-]+$/i.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  )
    return null;
  const labels = domain.split('.');
  return labels.length > 1 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) &&
    /^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(labels.at(-1)!)
    ? domain.toLowerCase()
    : null;
}

const typos: Record<string, string> = {
  'gmial.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmail.om': 'gmail.com',
  'outlok.com': 'outlook.com',
  'outllook.com': 'outlook.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'yaho.com': 'yahoo.com',
  'yahho.com': 'yahoo.com',
};

export function suggestedDomain(email: string | null): string | null {
  const domain = email && emailDomain(email);
  if (!domain) return null;
  const corrected = domain.replace(/\.con$/, '.com');
  return (
    (Object.hasOwn(typos, corrected) ? typos[corrected] : undefined) ??
    (corrected !== domain ? corrected : null)
  );
}
