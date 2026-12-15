import { fail, json } from '@/lib/api';
import { readBytesCapped } from '@/lib/http/body';
import { serviceClient } from '@/lib/db/service';
import {
  checkShowcaseFile,
  cleanTitle,
  MAX_ITEMS,
  MAX_UPLOAD_BYTES,
  pdfDownloadUrl,
} from '@/lib/profile/showcase';
import { withProfileWrite } from '@/lib/profile/write';

const BUCKET = 'showcase';

/**
 * POST /api/profile/showcase/upload?title=...&takeaway=...
 *
 * The body is the raw file: a JPEG, PNG or WebP photo (up to 4 MB) or a PDF (up to
 * 4 MB). What it is comes from its first bytes, never from the declared type or the
 * file name. The stored name is a random one under the rep's own folder, with an
 * extension we choose. Public bucket, because prospects read it.
 */
export const POST = withProfileWrite(async (rep, request) => {
  const bytes = await readBytesCapped(request, MAX_UPLOAD_BYTES);
  if (bytes === null) return fail('too_large', 413);
  const check = checkShowcaseFile(bytes);
  if (!check.ok) return fail(check.error, check.error === 'too_large' ? 413 : 400);
  const { file } = check;

  const query = new URL(request.url).searchParams;
  const title = cleanTitle(query.get('title'));
  const takeaway = cleanTitle(query.get('takeaway'), 160);
  if (file.kind === 'document' && !title) return fail('title_required', 400);

  const db = serviceClient();
  const { data: existing, error: listError } = await db
    .from('showcase_items')
    .select('position')
    .eq('user_id', rep.userId)
    .order('position', { ascending: false });
  if (listError) throw new Error(`showcase read failed: ${listError.message}`);
  if ((existing?.length ?? 0) >= MAX_ITEMS) return fail('showcase_full', 409);

  const path = `${rep.userId}/${crypto.randomUUID()}.${file.ext}`;
  const { error: uploadError } = await db.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: file.contentType, cacheControl: '31536000' });
  if (uploadError) throw new Error(`showcase upload failed: ${uploadError.message}`);

  const { publicUrl: storedUrl } = db.storage.from(BUCKET).getPublicUrl(path).data;
  // A PDF is served as a download, never rendered inline on our storage origin.
  const publicUrl = file.kind === 'document' ? pdfDownloadUrl(storedUrl) : storedUrl;
  const { data: item, error } = await db
    .from('showcase_items')
    .insert({
      user_id: rep.userId,
      kind: file.kind,
      title,
      url: publicUrl,
      storage_path: path,
      takeaway,
      position: (existing?.[0]?.position ?? -1) + 1,
    })
    .select('id, kind, title, url, takeaway, position')
    .single();
  if (error || !item) {
    await db.storage.from(BUCKET).remove([path]);
    if (error?.code === '23514' && error.message.includes('showcase_full')) {
      return fail('showcase_full', 409);
    }
    throw new Error(`showcase insert failed: ${error?.message ?? 'no row'}`);
  }

  return json({ item });
});
