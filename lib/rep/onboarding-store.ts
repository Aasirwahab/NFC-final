import 'server-only';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import type { Json, Row } from '@/lib/db/types';
import { parseSiteDrafts, type SiteDrafts } from './site-draft';
import type { Practice, SiteStatus } from './onboarding';

/** rep_setup: one row per rep, read and written only while ONBOARDING_ENABLED is on. */

export type Site = {
  url: string;
  startedAt: string | null;
  status: SiteStatus;
  drafts: SiteDrafts | null;
};
export type Setup = { step: number; finished: boolean; practice: Practice; site: Site | null };

/** A reading that has not finished by now never will: the server stopped. */
export const READING_GIVES_UP_MS = 90_000;

export function toSetup(
  row: Pick<
    Row<'rep_setup'>,
    | 'step'
    | 'practice'
    | 'finished_at'
    | 'site_status'
    | 'site_started_at'
    | 'site_drafts'
    | 'site_url'
  >,
  now = Date.now(),
): Setup {
  const stalled =
    row.site_status === 'reading' &&
    (!row.site_started_at || now - Date.parse(row.site_started_at) >= READING_GIVES_UP_MS);
  const drafts = row.site_status === 'ready' ? parseSiteDrafts(row.site_drafts) : null;
  return {
    step: row.step,
    finished: Boolean(row.finished_at),
    practice: row.practice as Practice,
    site: row.site_url
      ? {
          url: row.site_url,
          startedAt: row.site_started_at,
          status: stalled
            ? 'failed'
            : row.site_status === 'ready' && !drafts
              ? 'empty'
              : ((row.site_status ?? 'kept') as SiteStatus),
          drafts,
        }
      : null,
  };
}

/** Null when this rep has never been in setup. Throws when it cannot be read. */
export async function getSetup(userId: string): Promise<Setup | null> {
  const row = readOne(
    'rep setup read',
    await serviceClient()
      .from('rep_setup')
      .select('step,practice,finished_at,site_status,site_started_at,site_drafts,site_url')
      .eq('user_id', userId)
      .maybeSingle(),
  );
  return row ? toSetup(row) : null;
}

type SetupPatch = Partial<
  Pick<
    Row<'rep_setup'>,
    'step' | 'finished_at' | 'practice' | 'site_url' | 'site_status' | 'site_started_at'
  >
> & { site_drafts?: Json | null };

export async function saveSetup(userId: string, patch: SetupPatch): Promise<boolean> {
  const { error } = await serviceClient()
    .from('rep_setup')
    .upsert({ user_id: userId, ...patch }, { onConflict: 'user_id' });
  return !error;
}

export async function advanceSetup(
  userId: string,
  next: number,
  finishedAt?: string,
): Promise<boolean> {
  const { error } = await serviceClient()
    .from('rep_setup')
    .update({ step: next, ...(finishedAt ? { finished_at: finishedAt } : {}) })
    .eq('user_id', userId)
    .lt('step', next);
  return !error;
}

/** Stores a finished reading, unless the rep has since given another website. */
export async function saveReading(
  userId: string,
  reading: { url: string; startedAt: string },
  result: { status: SiteStatus; drafts: SiteDrafts | null },
): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('rep_setup')
    .update({ site_status: result.status, site_drafts: result.drafts as Json | null })
    .eq('user_id', userId)
    .eq('site_url', reading.url)
    .eq('site_started_at', reading.startedAt)
    .select('user_id')
    .maybeSingle();
  if (error) throw new Error(`site drafts write failed: ${error.message}`);
  return !!data;
}
