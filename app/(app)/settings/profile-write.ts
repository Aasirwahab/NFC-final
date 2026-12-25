import 'server-only';
import { checkBookingLink } from '@/lib/booking/check';
import { readMany } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { bookingUrlSchema } from '@/lib/schemas/profile';

/** The profile writes that Settings and first-time setup share, so both keep the same rules. */

type Db = ReturnType<typeof serviceClient>;

/**
 * The booking link a form submitted, checked once for every form that carries one: unchanged
 * (or absent) means no change, so a saved link is never re-checked or lost by an unrelated save.
 * `patienceMs`: stop waiting for a slow booking site after this long and take the link as typed.
 */
export async function bookingChange(
  db: Db,
  userId: string,
  submitted: FormDataEntryValue | null,
  patienceMs?: number,
): Promise<{ error: string } | { bookingUrl: string | null | undefined }> {
  if (submitted === null) return { bookingUrl: undefined };
  const { data: stored, error } = await db
    .from('profiles')
    .select('booking_url')
    .eq('id', userId)
    .maybeSingle();
  if (error) return { error: 'Could not save your profile.' };
  if (submitted === (stored?.booking_url ?? '')) return { bookingUrl: undefined };

  const booking = bookingUrlSchema.safeParse(submitted);
  if (!booking.success)
    return { error: booking.error.issues[0]?.message ?? 'Check the form and try again.' };
  const bookingUrl = booking.data;
  const reach = !bookingUrl
    ? 'ok'
    : patienceMs
      ? await Promise.race([
          checkBookingLink(bookingUrl),
          new Promise<'unknown'>((resolve) => setTimeout(resolve, patienceMs, 'unknown')),
        ])
      : await checkBookingLink(bookingUrl);
  if (reach === 'own')
    return { error: 'That link ends up back on this app. Paste your booking page link.' };
  if (reach === 'missing') {
    return {
      error:
        'That booking link does not open a page. Copy it again from your booking tool, then save.',
    };
  }
  return { bookingUrl };
}

export type BusinessPatch = {
  company_name?: string;
  tagline?: string | null;
  website?: string | null;
  services?: string[];
};

/** Saves only the business fields given. The company name is what every other field hangs on. */
export async function writeBusiness(
  db: Db,
  userId: string,
  patch: BusinessPatch,
  batch?: { business?: BusinessPatch },
): Promise<'saved' | 'company_needed' | 'failed'> {
  const { data: stored, error } = await db
    .from('business_profiles')
    .select('company_name')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return 'failed';
  const company_name = (patch.company_name ?? stored?.company_name ?? '').trim();
  // A new, approved setup may have a verified pitch or URL but no name.
  // Keep the required text column blank in that case. Never clear a saved name.
  if (
    batch &&
    !stored?.company_name &&
    !company_name &&
    (patch.tagline || patch.website || (stored && patch.website === null))
  ) {
    batch.business = { ...patch, company_name: '' };
    return 'saved';
  }
  if (!company_name) {
    const anything =
      stored || patch.tagline?.trim() || patch.website?.trim() || patch.services?.length;
    return anything ? 'company_needed' : 'saved';
  }
  if (batch) {
    batch.business = { ...patch, company_name };
    return 'saved';
  }
  const { error: writeError } = await db
    .from('business_profiles')
    .upsert({ user_id: userId, ...patch, company_name }, { onConflict: 'user_id' });
  return writeError ? 'failed' : 'saved';
}

/** One entry per topic: this replaces it. Imported notes keep their own rows. */
export async function writeKnowledge(
  db: Db,
  userId: string,
  topic: string,
  content: string,
): Promise<boolean> {
  const { data: existing, error: readError } = await db
    .from('knowledge_base')
    .select('id')
    .eq('user_id', userId)
    .eq('topic', topic)
    .eq('source', 'manual')
    .maybeSingle();
  if (readError) return false;
  if (!existing && !content) return true;
  const { error } = existing
    ? await db.from('knowledge_base').update({ content }).eq('id', existing.id)
    : await db.from('knowledge_base').insert({ user_id: userId, topic, content });
  return !error;
}

/** The title that marks the one link added in first-time setup, so going back edits it. */
export const WORK_LINK_TITLE = 'My work';

export async function writeWorkLink(db: Db, userId: string, url: string | null): Promise<boolean> {
  const items = readMany(
    'work link read',
    await db
      .from('showcase_items')
      .select('id, kind, title, url, position')
      .eq('user_id', userId)
      .order('position', { ascending: false }),
  );
  const mine = items.find(({ kind, title }) => kind === 'link' && title === WORK_LINK_TITLE);
  if ((mine?.url ?? null) === url) return true;
  const { error } = !url
    ? await db.from('showcase_items').delete().eq('id', mine!.id).eq('user_id', userId)
    : mine
      ? await db.from('showcase_items').update({ url }).eq('id', mine.id).eq('user_id', userId)
      : await db.from('showcase_items').insert({
          user_id: userId,
          kind: 'link',
          title: WORK_LINK_TITLE,
          url,
          position: (items[0]?.position ?? -1) + 1,
        });
  return !error;
}

/**
 * Fallback before the offer columns are joined. Add plain topics without touching existing rows.
 */
export async function writeTopics(
  db: Db,
  userId: string,
  topics: string[],
  batch?: { topics?: string[] },
): Promise<boolean> {
  const entries = readMany(
    'setup topics read',
    await db.from('playbook_entries').select('problem').eq('user_id', userId),
  );
  const key = (text: string) => text.trim().toLowerCase();
  const have = new Set(entries.map(({ problem }) => key(problem)));
  if (batch) {
    batch.topics = topics.filter((topic) => !have.has(key(topic)));
    return true;
  }
  const start = Date.now();
  // One millisecond apart: the capture screen lists them oldest first, in the order picked.
  const added = topics
    .filter((topic) => !have.has(key(topic)))
    .map((problem, i) => ({
      user_id: userId,
      problem,
      created_at: new Date(start + i).toISOString(),
    }));
  if (!added.length) return true;
  const { error } = await db.from('playbook_entries').insert(added);
  return !error;
}
