import { z } from 'zod';

// Match the host itself and its subdomains. Regional mailbox brands also use country suffixes.
const sharedHosts = [
  'gmail.com',
  'googlemail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  'qq.com',
  '163.com',
  'tuta.com',
  'tutanota.com',
  'fastmail.com',
  'hey.com',
  'mailinator.com',
  'guerrillamail.com',
  'yopmail.com',
  '10minutemail.com',
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'linktr.ee',
  'lnkd.in',
  'wixsite.com',
  'wordpress.com',
  'blogspot.com',
  'github.io',
  'vercel.app',
  'netlify.app',
  'myshopify.com',
  'webflow.io',
  'squarespace.com',
  'notion.site',
  'google.com',
  'carrd.co',
  'weebly.com',
];
const regionalMail =
  /(?:^|\.)(?:hotmail|outlook|live|msn|yahoo|ymail|rocketmail|aol|gmx|zoho|zohomail)\.(?:(?:co|com)\.[a-z]{2}|com|net|eu|[a-z]{2})$/;

function sharedDomain(host: string) {
  return (
    regionalMail.test(host) ||
    sharedHosts.some((suffix) => host === suffix || host.endsWith('.' + suffix))
  );
}

const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const role =
  /^(?:admin|billing|careers|contact|enquiries|hello|help|hr|info|jobs|mail|marketing|office|press|reception|recruiting|sales|security|staff|support|team|webmaster)$/;

export function nameKey(name: string | null | undefined) {
  const parts = (name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .split(/\s+/);
  return parts.length > 1 && parts.every((part) => /^[a-z][a-z'-]*$/.test(part))
    ? parts.join(' ')
    : null;
}

export function companyDomain(website: string | null | undefined) {
  if (!website) return null;
  try {
    const url = new URL(website.includes('://') ? website : 'https://' + website);
    const domain = url.hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.$/, '');
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      !dnsName.test(domain) ||
      sharedDomain(domain) ||
      /^(?:co|com|org|net|gov|ac)\.[a-z]{2}$/.test(domain)
    )
      return null;
    return domain;
  } catch {
    return null;
  }
}

export function matchedEmail(value: unknown, name: string, domain: string): string | null {
  const parsed = z.email().max(254).safeParse(value);
  if (!parsed.success) return null;
  const email = parsed.data.toLowerCase();
  const [local, host] = email.split('@');
  if (!local || host !== domain || sharedDomain(host) || !/^[a-z][a-z._-]*$/.test(local))
    return null;
  const compact = (part: string) => part.replace(/[^a-z]/g, '');
  if (role.test(compact(local))) return null;
  const parts = nameKey(name)?.split(' ').map(compact);
  if (!parts) return null;
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (first === last || first.length < 2 || last.length < 2) return null;
  return [
    first + last,
    last + first,
    first[0] + last,
    first + last[0],
    parts.join(''),
    first +
      parts
        .slice(1, -1)
        .map((part) => part[0])
        .join('') +
      last,
  ].includes(compact(local))
    ? email
    : null;
}
