import { fail, json, readJson } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { MAX_ITEMS, parseShowcaseUrl } from '@/lib/profile/showcase';
import { linkBodySchema } from '@/lib/profile/showcase-schemas';
import { withProfileWrite } from '@/lib/profile/write';

/**
 * POST /api/profile/showcase/link: a video link (any https URL: YouTube, Vimeo, Loom,
 * an mp4) or a link (http or https). Nothing is fetched; the prospect's own browser
 * opens it in a new tab.
 */
export const POST = withProfileWrite(async (rep, request) => {
  const parsed = linkBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const { kind, title, takeaway } = parsed.data;
  const url = parseShowcaseUrl(parsed.data.url, kind);
  if (!url) return fail('invalid_url', 400);

  const db = serviceClient();
  const { data: existing, error: listError } = await db
    .from('showcase_items')
    .select('position')
    .eq('user_id', rep.userId)
    .order('position', { ascending: false });
  if (listError) throw new Error(`showcase read failed: ${listError.message}`);
  if ((existing?.length ?? 0) >= MAX_ITEMS) return fail('showcase_full', 409);

  const { data: item, error } = await db
    .from('showcase_items')
    .insert({
      user_id: rep.userId,
      kind,
      title,
      url,
      takeaway: takeaway ?? null,
      position: (existing?.[0]?.position ?? -1) + 1,
    })
    .select('id, kind, title, url, takeaway, position')
    .single();
  if (error || !item) {
    if (error?.code === '23514' && error.message.includes('showcase_full')) {
      return fail('showcase_full', 409);
    }
    throw new Error(`showcase insert failed: ${error?.message ?? 'no row'}`);
  }
  return json({ item });
});
