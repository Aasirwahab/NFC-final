'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { requireRep } from '@/lib/db/server';
import {
  createReportLink,
  revokeReportLinks,
  saveStandCost,
  shareEvent,
  TeamError,
} from '@/lib/db/team';
import { CURRENCIES, parseCost } from '@/lib/domain/stand-cost';
import { env } from '@/lib/env';

/** The database checks, for every one of these, that the caller manages this event's team now. */

const reportPath = (id: string) => `/events/team/${id}`;

export type CostState = { error?: string; cost?: string; currency?: string };

export async function saveCost(
  id: string,
  _previous: CostState,
  form: FormData,
): Promise<CostState> {
  if (!env.TEAMS_ENABLED || !z.uuid().safeParse(id).success) notFound();
  const rep = await requireRep();
  const typed = String(form.get('cost') ?? '');
  const cost = parseCost(typed);
  const currency = z.enum(CURRENCIES).safeParse(form.get('currency')).data;
  const kept = { cost: typed, currency };
  if (cost === undefined || !currency)
    return { ...kept, error: 'Type an amount above 0, like 4500.' };
  try {
    await saveStandCost(rep.userId, id, cost, currency);
  } catch (error) {
    if (error instanceof TeamError) notFound();
    console.error(JSON.stringify({ event: 'stand_cost_failed', error: String(error) }));
    return { ...kept, error: "Couldn't save. Try again." };
  }
  revalidatePath(reportPath(id));
  return {};
}

export type LinkState = { error?: string; url?: string; until?: string };

const topicsSchema = z.array(z.string().min(1).max(500)).max(200);

export async function createLink(id: string, topics: string[]): Promise<LinkState> {
  const approved = topicsSchema.safeParse(topics);
  if (!env.TEAMS_ENABLED || !z.uuid().safeParse(id).success || !approved.success) notFound();
  const rep = await requireRep();
  try {
    const { token, expiresAt } = await createReportLink(rep.userId, id, approved.data);
    revalidatePath(reportPath(id));
    return {
      url: new URL(`/report/${token}`, env.NEXT_PUBLIC_APP_URL).toString(),
      until: new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }).format(new Date(expiresAt)),
    };
  } catch (error) {
    if (error instanceof TeamError && error.code === 'link_limit')
      return { error: 'Daily link limit reached. Try again tomorrow.' };
    console.error(JSON.stringify({ event: 'report_link_failed', error: String(error) }));
    return { error: "Couldn't create the link. Try again." };
  }
}

export async function turnOffLinks(id: string): Promise<LinkState> {
  if (!env.TEAMS_ENABLED || !z.uuid().safeParse(id).success) notFound();
  const rep = await requireRep();
  try {
    await revokeReportLinks(rep.userId, id);
  } catch (error) {
    console.error(JSON.stringify({ event: 'report_unshare_failed', error: String(error) }));
    // Never let someone believe a live link is off.
    return { error: "Couldn't turn it off. It still works. Try again." };
  }
  revalidatePath(reportPath(id));
  return {};
}

/** The rep's own event, from their own event page. `earlier` adds the people already in it. */
export async function shareEventAction(form: FormData) {
  if (!env.TEAMS_ENABLED) notFound();
  const rep = await requireRep();
  const id = z.uuid().safeParse(form.get('id')).data;
  if (!id) notFound();
  let failed = false;
  try {
    await shareEvent(rep.userId, id, form.get('earlier') === 'true');
  } catch (error) {
    failed = true;
    console.error(JSON.stringify({ event: 'team_share_event_failed', error: String(error) }));
  }
  revalidatePath('/events', 'layout');
  redirect(`/events/${id}/results?tab=results${failed ? '&share=failed' : ''}`);
}
