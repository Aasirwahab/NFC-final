import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { openMailbox } from '@/lib/mailbox';
import type { EngineDeps } from './engine';
import { autopilotStore, type AutopilotDb } from './store';
import type { SendRow } from './types';

/**
 * Production wiring. The functions are called by name: they are declared in the migration, and
 * lib/db/types.ts lists only the ones scripts/gen-types.ts names.
 */
type NamedRpc = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { code: string } | null }>;
};

export async function autopilotRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (serviceClient() as unknown as NamedRpc).rpc(name, args);
  if (error) throw new Error(`${name} failed`, { cause: error.code });
  return data;
}

const db: AutopilotDb = {
  rpc: autopilotRpc,
  async readSend(sendId, userId) {
    const { data, error } = await serviceClient()
      .from('autopilot_sends')
      .select('*')
      .eq('id', sendId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(`autopilot send read failed: ${error.message}`);
    return data as SendRow | null;
  },
  async mailboxLost(userId, connectionId) {
    const { error } = await serviceClient()
      .from('mailbox_connections')
      .update({ status: 'disconnected' })
      .eq('user_id', userId)
      .eq('connection_id', connectionId);
    if (error) throw new Error(`mailbox status write failed: ${error.message}`);
  },
};

export function autopilotSecret(): string {
  if (!env.AUTOPILOT_SECRET_KEY) throw new Error('AUTOPILOT_SECRET_KEY is not set');
  return env.AUTOPILOT_SECRET_KEY;
}

export function autopilotDeps(): EngineDeps {
  return {
    store: autopilotStore(db),
    openMailbox,
    secret: autopilotSecret(),
    appUrl: env.NEXT_PUBLIC_APP_URL,
    now: Date.now,
    log(event, details) {
      console.log(JSON.stringify({ event, ...details }));
    },
  };
}
