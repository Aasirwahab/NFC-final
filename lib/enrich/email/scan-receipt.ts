import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';
import { companyDomain, nameKey } from './match';

const ttl = 10 * 60_000;

type Identity = { name: string | null; website: string | null };

function signature(owner: string, session: string, identity: Identity, until: number) {
  const name = nameKey(identity.name);
  const domain = companyDomain(identity.website);
  if (!name || !domain) return null;
  return createHmac('sha256', env.WORKER_SECRET)
    .update(JSON.stringify(['work-email-card-scan-v1', owner, session, name, domain, until]))
    .digest();
}

export function issueScanReceipt(owner: string, session: string, identity: Identity) {
  const until = Date.now() + ttl;
  const mac = signature(owner, session, identity, until);
  return mac ? until + '.' + mac.toString('base64url') : undefined;
}

export function validScanReceipt(
  receipt: string | undefined,
  owner: string,
  session: string,
  identity: Identity,
) {
  const parts = receipt?.match(/^(\d{13})\.([a-zA-Z0-9_-]{43})$/);
  if (!parts) return false;
  const until = Number(parts[1]);
  if (until <= Date.now()) return false;
  const mac = signature(owner, session, identity, until);
  return mac !== null && timingSafeEqual(mac, Buffer.from(parts[2]!, 'base64url'));
}
