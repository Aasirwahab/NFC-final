import { fail, json } from '@/lib/api';
import { readBytesCapped } from '@/lib/http/body';
import { serviceClient } from '@/lib/db/service';
import { checkPhoto, MAX_PHOTO_BYTES, ownPhotoPath } from '@/lib/profile/photo';
import { withProfileWrite } from '@/lib/profile/write';

const BUCKET = 'avatars';

/** The profile row is already updated, so a failed file delete is logged, never thrown. */
async function removeQuietly(db: ReturnType<typeof serviceClient>, path: string) {
  try {
    const { error } = await db.storage.from(BUCKET).remove([path]);
    if (error) throw new Error(error.message);
  } catch (storageError) {
    console.error(
      JSON.stringify({
        event: 'photo_orphan',
        path,
        error: storageError instanceof Error ? storageError.message : String(storageError),
      }),
    );
  }
}

/**
 * POST /api/profile/photo: the rep's own photo, a square JPEG the browser has
 * already cropped and shrunk. Stored in the public `avatars` bucket (the photo is
 * shown on pages any prospect may open) under the rep's own folder. The old file,
 * if we stored it, is removed.
 */
export const POST = withProfileWrite(async (rep, request) => {
  const bytes = await readBytesCapped(request, MAX_PHOTO_BYTES);
  if (bytes === null) return fail('too_large', 413);
  const check = checkPhoto(bytes);
  if (!check.ok) return fail(check.error, check.error === 'too_large' ? 413 : 400);

  const db = serviceClient();
  const { data: before, error: readError } = await db
    .from('profiles')
    .select('photo_url')
    .eq('id', rep.userId)
    .maybeSingle();
  if (readError) throw new Error(`profile photo read failed: ${readError.message}`);
  if (!before) return fail('save_your_name_first', 409);

  const path = `${rep.userId}/${crypto.randomUUID()}.jpg`;

  const { error: uploadError } = await db.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (uploadError) throw new Error(`photo upload failed: ${uploadError.message}`);

  const { publicUrl } = db.storage.from(BUCKET).getPublicUrl(path).data;
  const prefix = db.storage.from(BUCKET).getPublicUrl('').data.publicUrl;

  const { data: updated, error } = await db
    .from('profiles')
    .update({ photo_url: publicUrl })
    .eq('id', rep.userId)
    .select('id');
  if (error || !updated || updated.length === 0) {
    await db.storage.from(BUCKET).remove([path]);
    if (error) throw new Error(`profile photo update failed: ${error.message}`);
    return fail('save_your_name_first', 409);
  }

  const old = ownPhotoPath(before.photo_url, prefix);
  if (old && old !== path && old.startsWith(`${rep.userId}/`)) {
    await removeQuietly(db, old);
  }

  return json({ photo_url: publicUrl });
});

/** DELETE /api/profile/photo: back to initials. */
export const DELETE = withProfileWrite(async (rep) => {
  const db = serviceClient();
  const prefix = db.storage.from(BUCKET).getPublicUrl('').data.publicUrl;
  const { data: before, error: readError } = await db
    .from('profiles')
    .select('photo_url')
    .eq('id', rep.userId)
    .maybeSingle();
  if (readError) throw new Error(`profile photo read failed: ${readError.message}`);

  const { error } = await db.from('profiles').update({ photo_url: null }).eq('id', rep.userId);
  if (error) throw new Error(`profile photo update failed: ${error.message}`);

  const old = ownPhotoPath(before?.photo_url ?? null, prefix);
  if (old && old.startsWith(`${rep.userId}/`)) await removeQuietly(db, old);

  return json({ ok: true });
});
