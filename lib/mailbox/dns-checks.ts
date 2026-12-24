import { emailDomain } from '@/lib/autopilot/address';
import type { MailboxProviderId } from './types';

export type MailDns = {
  mx(domain: string): Promise<{ exchange: string; priority: number }[]>;
  a(domain: string): Promise<string[]>;
  aaaa(domain: string): Promise<string[]>;
  txt(domain: string): Promise<string[][]>;
};

export const DAY_MS = 86_400_000;
export type MailRoute = 'accepts' | 'no_mail' | 'unknown';

async function records<T>(query: () => Promise<T[]>): Promise<T[] | null> {
  try {
    return await query();
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    return code === 'ENODATA' || code === 'ENOTFOUND' ? [] : null;
  }
}

export function createMailRouteCheck(dns: MailDns, now = Date.now) {
  const cache = new Map<string, { until: number; result: Promise<MailRoute> }>();
  async function lookup(domain: string): Promise<MailRoute> {
    const mx = await records(() => dns.mx(domain));
    if (!mx) return 'unknown';
    if (mx.length)
      return mx.some(({ exchange }) => exchange && exchange !== '.') ? 'accepts' : 'no_mail';
    const answers = await Promise.all([
      records(() => dns.a(domain)),
      records(() => dns.aaaa(domain)),
    ]);
    if (answers.some((answer) => answer?.length)) return 'accepts';
    return answers.includes(null) ? 'unknown' : 'no_mail';
  }
  return (domain: string): Promise<MailRoute> => {
    const at = now();
    const previous = cache.get(domain);
    if (previous && previous.until > at) return previous.result;
    cache.delete(domain);
    if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
    const started = { until: at + DAY_MS, result: lookup(domain) };
    cache.set(domain, started);
    void started.result.then((result) => {
      if (result === 'unknown' && cache.get(domain) === started) cache.delete(domain);
    });
    return started.result;
  };
}

const consumerDomains = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'hotmail.co.uk',
  'outlook.co.uk',
  'live.co.uk',
  'yahoo.co.uk',
]);

export type SenderAuth = {
  spf: boolean | null;
  dmarc: boolean | null;
  dkim: 'confirmed' | 'could_not_confirm';
};

export async function checkSender(
  dns: MailDns,
  address: string,
  provider: MailboxProviderId,
): Promise<SenderAuth | null> {
  const domain = emailDomain(address);
  if (!domain || consumerDomains.has(domain) || provider === 'fake') return null;
  const selectors = provider === 'google' ? ['google'] : ['selector1', 'selector2'];
  async function has(name: string, pattern: RegExp) {
    const txt = await records(() => dns.txt(name));
    return txt?.some((parts) => pattern.test(parts.join('').trim())) ?? null;
  }
  const [spf, dmarc, keys] = await Promise.all([
    has(domain, /^v=spf1(?:\s|$)/i),
    has('_dmarc.' + domain, /^v=dmarc1(?:\s*;|$)/i),
    Promise.all(
      selectors.map((selector) =>
        has(selector + '._domainkey.' + domain, /(?:^|;)\s*p\s*=\s*[a-z0-9+/]+/i),
      ),
    ),
  ]);
  return { spf, dmarc, dkim: keys.includes(true) ? 'confirmed' : 'could_not_confirm' };
}

export function senderWarning(check: { spf?: unknown; dmarc?: unknown } | null): string | null {
  const missing = [check?.spf === false && 'SPF', check?.dmarc === false && 'DMARC'].filter(
    Boolean,
  );
  return missing.length
    ? 'Your email may land in spam. Ask whoever runs your company email to add: ' +
        missing.join(' and ')
    : null;
}
