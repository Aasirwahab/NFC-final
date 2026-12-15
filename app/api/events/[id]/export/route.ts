import { fail, withRep } from '@/lib/api';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { loadLeadRows } from '@/lib/db/leads-export';
import { leadsCsv } from '@/lib/domain/leads-csv';
import { isUuid } from '@/lib/domain/ids';

/**
 * GET /api/events/[id]/export — the event's leads as CSV (spec §26 Phase 7).
 * Live sessions only; the private note is never exported (§23.1).
 */
export const GET = withRep(async (rep, _request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  if (!isUuid(id)) return fail('not_found', 404);
  const db = serviceClient();

  // A failed read throws, so withRep answers 500 rather than a partial file or a 404.
  const event = readOne(
    'export event read',
    await db.from('events').select('id, name').eq('id', id).eq('user_id', rep.userId).maybeSingle(),
  );
  if (!event) return fail('event_not_found', 404);

  const rows = await loadLeadRows(rep.userId, id);
  const slug = event.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

  return new Response(leadsCsv(rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="leads-${slug || event.id.slice(0, 8)}.csv"`,
      'cache-control': 'no-store',
    },
  });
});
