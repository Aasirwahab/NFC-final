import { z } from 'zod';

const genericDomains =
  /(?:^|\.)(?:gmail\.com|hotmail\.com|outlook\.com|yahoo\.com|icloud\.com|proton\.me|linkedin\.com|facebook\.com|instagram\.com|linktr\.ee|wixsite\.com|wordpress\.com|github\.io|vercel\.app|netlify\.app|google\.com)$/;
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
      genericDomains.test(domain) ||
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
  if (!local || host !== domain || !/^[a-z][a-z._-]*$/.test(local)) return null;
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
