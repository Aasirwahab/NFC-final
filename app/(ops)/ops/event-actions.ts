'use server';

import { revalidatePath } from 'next/cache';
import { requireStaff } from '@/lib/auth/staff';
import { audit } from '@/lib/ops/audit';
import { setEventLive } from '@/lib/search/event';
import type { CheckResult } from '@/lib/search/server';
import { withRedis } from '@/lib/security/once';
import { checkEvent } from './event-check';

export async function checkEventAction(): Promise<{ message?: string; results?: CheckResult[] }> {
  const staff = await requireStaff();
  const claimed = await withRedis(
    async (redis) =>
      (await redis.set('taplead:once:ops:event-check', '1', { nx: true, ex: 60 })) === 'OK',
  );
  if (claimed === null) return { message: 'Redis is not answering' };
  if (!claimed) {
    return { message: 'Wait a minute and try again.' };
  }
  const results = await checkEvent();
  await audit({
    actor: staff.email,
    action: 'check_before_event',
    meta: { results: Object.fromEntries(results.map(({ label, ok }) => [label, ok])) },
  });
  return { results };
}

export async function eventLiveAction(
  _previous?: { message: string },
  form?: FormData,
): Promise<{ message: string }> {
  const staff = await requireStaff();
  const minutes = Number(form?.get('minutes'));
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720) {
    return { message: 'Enter 1 to 720 minutes.' };
  }
  if (!(await setEventLive(minutes))) return { message: 'Redis is not answering' };
  await audit({ actor: staff.email, action: 'event_live', meta: { minutes } });
  revalidatePath('/ops');
  return { message: 'Event checks started.' };
}
