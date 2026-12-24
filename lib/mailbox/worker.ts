import 'server-only';
import { serviceClient } from '@/lib/db/service';
import { createMailRouteCheck } from './dns-checks';
import { createSenderCheckHandler } from './sender-check';
import type { MailboxProviderId } from './types';
import { workerDns } from './worker-dns';

export const checkRecipientDomain = createMailRouteCheck(workerDns);

export const senderCheck = createSenderCheckHandler({
  dns: workerDns,
  now: Date.now,
  async read(userId, connectionId) {
    const { data, error } = await serviceClient()
      .from('mailbox_connections')
      .select('address, provider, sender_checked_at')
      .eq('user_id', userId)
      .eq('connection_id', connectionId)
      .eq('status', 'connected')
      .maybeSingle();
    if (error) throw new Error('sender check read failed');
    return (
      data && {
        address: data.address,
        provider: data.provider as MailboxProviderId,
        checkedAt: data.sender_checked_at,
      }
    );
  },
  async save(userId, connectionId, at, result) {
    const { error } = await serviceClient()
      .from('mailbox_connections')
      .update({ sender_checked_at: at, sender_auth: result })
      .eq('user_id', userId)
      .eq('connection_id', connectionId)
      .eq('status', 'connected');
    if (error) throw new Error('sender check save failed');
  },
});
