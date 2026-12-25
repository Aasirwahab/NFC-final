import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { env } from '@/lib/env';
import { needsSummaryEdit } from '@/lib/rep/needs-summary';

type Context = { params: Promise<{ id: string }> };

export const POST = withRep(async (rep, request, context: Context) => {
  const { id } = await context.params;
  if (!env.NEEDS_SUMMARY_ENABLED || !isUuid(id)) return fail('not_found', 404);
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return fail('invalid_request', 400);
  const parsed = needsSummaryEdit.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);

  const db = serviceClient();
  const { line, text, revision, version } = parsed.data;
  const { data, error } = await db.rpc('save_needs_summary', {
    p_session_id: id,
    p_user_id: rep.userId,
    p_revision: revision,
    p_version: version,
    p_line: line,
    p_text: text,
  });
  if (error) return fail('summary_unavailable', 503);
  if (data === 'missing') return fail('not_found', 404);
  if (data === 'conflict') return fail('summary_changed', 409);
  if (data !== 'saved') return fail('invalid_request', 400);
  return json({ ok: true });
});
