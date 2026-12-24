import 'server-only';
import { Resolver } from 'node:dns/promises';
import type { MailDns } from './dns-checks';

const timeout = 1500;

// Each query has its own resolver so cancelling one timeout cannot cancel another lead's check.
function query<T>(resolve: (dns: Resolver) => Promise<T>): Promise<T> {
  const dns = new Resolver({ timeout, tries: 1 });
  const timer = setTimeout(() => dns.cancel(), timeout);
  return resolve(dns).finally(() => clearTimeout(timer));
}

export const workerDns: MailDns = {
  mx: (domain) => query((dns) => dns.resolveMx(domain)),
  a: (domain) => query((dns) => dns.resolve4(domain)),
  aaaa: (domain) => query((dns) => dns.resolve6(domain)),
  txt: (domain) => query((dns) => dns.resolveTxt(domain)),
};
