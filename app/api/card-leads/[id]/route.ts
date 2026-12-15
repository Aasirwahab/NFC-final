import { z } from 'zod';
import { fail, json, withRep } from '@/lib/api';
import { deleteCardLead } from '@/lib/db/card-leads';

export const dynamic = 'force-dynamic';

/** DELETE /api/card-leads/[id]: a rep deletes details left on one of their own cards. */
export const DELETE = withRep(
  async (rep, _request, context: { params: Promise<{ id: string }> }) => {
    const parsed = z.object({ id: z.uuid() }).safeParse(await context.params);
    if (!parsed.success) return fail('not_found', 404);
    if (!(await deleteCardLead(rep.userId, parsed.data.id))) return fail('not_found', 404);
    return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
  },
);
