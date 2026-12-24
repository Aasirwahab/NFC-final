import { z } from 'zod';
import { PermanentJobError, type JobHandler } from '@/lib/jobs/types';
import { checkSender, DAY_MS, type MailDns, type SenderAuth } from './dns-checks';
import type { MailboxProviderId } from './types';

type Sender = {
  address: string;
  provider: MailboxProviderId;
  checkedAt: string | null;
};

export function createSenderCheckHandler(deps: {
  dns: MailDns;
  now(): number;
  read(userId: string, connectionId: string): Promise<Sender | null>;
  save(userId: string, connectionId: string, at: string, result: SenderAuth): Promise<void>;
}): JobHandler {
  return async (context) => {
    const job = z.object({ connection_id: z.uuid() }).safeParse(context.job.payload);
    if (!job.success) throw new PermanentJobError('sender check has no connection');
    const userId = context.job.user_id;
    const id = job.data.connection_id;
    const sender = await deps.read(userId, id);
    if (!sender) return;
    const due = Date.parse(sender.checkedAt ?? '') + DAY_MS;
    if (due > deps.now()) context.defer(Math.ceil((due - deps.now()) / 1000));

    const result = await checkSender(deps.dns, sender.address, sender.provider);
    if (!result) return;
    await deps.save(userId, id, new Date(deps.now()).toISOString(), result);
    context.defer(DAY_MS / 1000);
  };
}
