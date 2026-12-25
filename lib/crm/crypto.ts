import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { open, seal } from '@/lib/mailbox/crypto';
import type { Tokens } from './providers';

const tokenSchema = z.object({
  access: z.string(),
  refresh: z.string(),
  expiresAt: z.number(),
  account: z.string(),
});
const context = (rep: string, account: string) => 'crm:hubspot:' + rep + ':' + account;

export const encryptTokens = (secret: string, rep: string, tokens: Tokens) =>
  seal(secret, 'mailbox-token', context(rep, tokens.account), JSON.stringify(tokens));

export function decryptTokens(secret: string, rep: string, account: string, cipher: string) {
  const plain = open(secret, 'mailbox-token', context(rep, account), cipher);
  if (!plain) return null;
  try {
    const parsed = tokenSchema.safeParse(JSON.parse(plain));
    return parsed.success && parsed.data.account === account ? parsed.data : null;
  } catch {
    return null;
  }
}

export const stateSeconds = 600;
export const stateNonce = () => randomBytes(32).toString('base64url');
export const stateDigest = (state: string) => createHash('sha256').update(state).digest('hex');
export const stateCookie = { name: 'crm_hubspot', path: '/api/crm/hubspot/callback' };
export const sealState = (secret: string, rep: string, state: string) =>
  seal(secret, 'oauth-state', 'crm:hubspot:' + rep, state);

export function validatesState(secret: string, rep: string, state: string, cookie?: string) {
  return (
    /^[\w-]{43}$/.test(state) && open(secret, 'oauth-state', 'crm:hubspot:' + rep, cookie) === state
  );
}
