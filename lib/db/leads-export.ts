import 'server-only';
import { readMany } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import type { LeadRow } from '@/lib/domain/leads-csv';

const COLUMNS =
  'id, card_id, event_sequence_number, colour_tag, prospect_name, prospect_company, prospect_email, prospect_phone, linkedin_url, prospect_website, problems, custom_problems, registered_at, first_viewed_at, prospect_submitted_email, prospect_submitted_phone, niche, prospect_form_answers, preferred_channel, followup_sent_at, followup_outcome, events(name), cards:cards!sessions_card_id_fkey(prospect_details_removed)';

/** The API returns at most this many rows a request (supabase/config.toml max_rows). */
const PAGE = 1000;
/** Session ids per bookings/requests lookup, so the URL stays short. */
const ID_CHUNK = 200;

/**
 * Every row of a query, page by page. `run` must order by a unique key, or pages
 * could skip or repeat rows. A failed page throws, so a partial file is never served.
 * shortcut: offset pages, so a lead removed mid-export can shift one row past a page
 * boundary; upgrade to keyset paging if a rep ever has more than a few thousand leads.
 */
async function allPages<T>(
  label: string,
  run: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const rows = readMany(label, await run(from, from + PAGE - 1)) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/**
 * The rep's live leads as export rows: active, not erased, owned by `userId`.
 * With an event id, only that event; without, every lead including those with no
 * event. A failed read throws, so the route answers 500 rather than a partial file.
 */
export async function loadLeadRows(userId: string, eventId?: string): Promise<LeadRow[]> {
  const db = serviceClient();
  const loaded = await allPages('export sessions read', (from, to) => {
    let query = db
      .from('sessions')
      .select(COLUMNS)
      .eq('user_id', userId)
      .eq('status', 'active')
      .is('erasure_requested_at', null);
    if (eventId) query = query.eq('event_id', eventId);
    return query
      .order('event_sequence_number', { ascending: true })
      .order('registered_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);
  });
  // A lead whose prospect removed their details is hidden from everyone, exports included.
  const sessions = loaded.filter((s) => !s.cards?.prospect_details_removed);
  if (!sessions.length) return [];

  const booked = new Set<string>();
  // Newest first, so the first row seen per session is the latest.
  const latest = new Map<string, LeadRow['request']>();
  for (let i = 0; i < sessions.length; i += ID_CHUNK) {
    const ids = sessions.slice(i, i + ID_CHUNK).map((s) => s.id);
    const [bookings, requests] = await Promise.all([
      allPages('export bookings read', (from, to) =>
        db
          .from('bookings')
          .select('id, session_id')
          .in('session_id', ids)
          .eq('status', 'confirmed')
          .order('id', { ascending: true })
          .range(from, to),
      ),
      allPages('export requests read', (from, to) =>
        db
          .from('prospect_requests')
          .select('id, session_id, channel, kind, best_time, created_at, contact_value')
          .in('session_id', ids)
          .in('status', ['open', 'done'])
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      ),
    ]);
    for (const b of bookings) if (b.session_id) booked.add(b.session_id);
    for (const r of requests) {
      if (r.session_id && !latest.has(r.session_id)) {
        latest.set(r.session_id, {
          channel: r.channel,
          kind: r.kind,
          created_at: r.created_at,
          best_time: r.best_time,
          contact_value: r.contact_value,
        });
      }
    }
  }

  return sessions.map(({ id, events, ...s }) => ({
    ...s,
    event_name: events?.name ?? null,
    booked: booked.has(id),
    request: latest.get(id) ?? null,
  }));
}
