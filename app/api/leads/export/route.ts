import { withRep } from '@/lib/api';
import { loadLeadRows } from '@/lib/db/leads-export';
import { leadsCsv } from '@/lib/domain/leads-csv';

/**
 * GET /api/leads/export — every live lead of the rep, across all events and the
 * ones with no event, as CSV. Same shape as the per-event export; the private
 * note is never exported (§23.1).
 */
export const GET = withRep(async (rep) => {
  const rows = await loadLeadRows(rep.userId);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(leadsCsv(rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="leads-all-${day}.csv"`,
      'cache-control': 'no-store',
    },
  });
});
