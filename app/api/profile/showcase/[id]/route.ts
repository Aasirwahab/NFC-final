import { fail, json, readJson } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { patchBodySchema } from '@/lib/profile/showcase-schemas';
import { withProfileWrite } from '@/lib/profile/write';

const BUCKET = 'showcase';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Context = { params: Promise<{ id: string }> };

/** PATCH /api/profile/showcase/[id]: title, takeaway, or move up/down one place. */
export const PATCH = withProfileWrite(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!UUID.test(id)) return fail('invalid_request', 400);
  const parsed = patchBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const { title, takeaway, move } = parsed.data;

  const db = serviceClient();
  const { data: all, error } = await db
    .from('showcase_items')
    .select('id')
    .eq('user_id', rep.userId)
    .order('position', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw new Error(`showcase read failed: ${error.message}`);
  const ids = (all ?? []).map((row) => row.id);
  const index = ids.indexOf(id);
  if (index < 0) return fail('not_found', 404);

  const patch: { title?: string; takeaway?: string | null } = {};
  if (title !== undefined) patch.title = title;
  if (takeaway !== undefined) patch.takeaway = takeaway;
  if (Object.keys(patch).length > 0) {
    const { error: updateError } = await db
      .from('showcase_items')
      .update(patch)
      .eq('id', id)
      .eq('user_id', rep.userId);
    if (updateError) throw new Error(`showcase update failed: ${updateError.message}`);
  }

  if (move) {
    const target = move === 'up' ? index - 1 : index + 1;
    if (target >= 0 && target < ids.length) {
      [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    }
    // Rewrite every position 0..n so ties never survive a move.
    for (const [position, itemId] of ids.entries()) {
      const { error: moveError } = await db
        .from('showcase_items')
        .update({ position })
        .eq('id', itemId)
        .eq('user_id', rep.userId);
      if (moveError) throw new Error(`showcase move failed: ${moveError.message}`);
    }
  }

  return json({ ok: true });
}, 'profileMinor');

/** DELETE /api/profile/showcase/[id]: the item, and its stored file if it has one. */
export const DELETE = withProfileWrite(async (rep, _request, context: Context) => {
  const { id } = await context.params;
  if (!UUID.test(id)) return fail('invalid_request', 400);

  const db = serviceClient();
  const { data: item, error } = await db
    .from('showcase_items')
    .delete()
    .eq('id', id)
    .eq('user_id', rep.userId)
    .select('storage_path')
    .maybeSingle();
  if (error) throw new Error(`showcase delete failed: ${error.message}`);
  if (!item) return fail('not_found', 404);

  // Only ever a file under the rep's own folder, whatever the row says.
  const path = item.storage_path;
  if (path && path.startsWith(`${rep.userId}/`) && !path.includes('..')) {
    // The row is already gone, so a failed file delete is not the rep's problem: log the
    // orphan for cleanup and report success.
    try {
      const { error: removeError } = await db.storage.from(BUCKET).remove([path]);
      if (removeError) throw new Error(removeError.message);
    } catch (storageError) {
      console.error(
        JSON.stringify({
          event: 'showcase_orphan',
          path,
          error: storageError instanceof Error ? storageError.message : String(storageError),
        }),
      );
    }
  }

  return json({ ok: true });
});
