import 'server-only';
import { readMany, readOne } from '@/lib/db/read';
import { serviceClient } from './service';

/** One thing in a rep's showcase, as the settings page and the prospect page read it. */
export type ShowcaseItem = {
  id: string;
  kind: 'video' | 'photo' | 'document' | 'link';
  title: string | null;
  url: string;
  takeaway: string | null;
};

export type ShowcaseQuote = {
  quote: string;
  name: string | null;
  role: string | null;
  company: string | null;
};

export type Showcase = { items: ShowcaseItem[]; quote: ShowcaseQuote | null };

const KINDS = new Set(['video', 'photo', 'document', 'link']);

/**
 * The rep's showcase, items in order plus the quote. Service client, scoped by
 * user_id: prospects never reach these tables directly (RLS is owner-only).
 * An empty showcase is `{ items: [], quote: null }`; the page hides it.
 */
export async function loadShowcase(userId: string): Promise<Showcase> {
  const db = serviceClient();
  const [itemsRes, quoteRes] = await Promise.all([
    db
      .from('showcase_items')
      .select('id, kind, title, url, takeaway')
      .eq('user_id', userId)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true }),
    db
      .from('showcase_quote')
      .select('quote, name, role, company')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);
  const rows = readMany('showcase items read', itemsRes);
  const quote = readOne('showcase quote read', quoteRes);

  return {
    items: rows
      .filter((row) => KINDS.has(row.kind))
      .map((row) => ({
        id: row.id,
        kind: row.kind as ShowcaseItem['kind'],
        title: row.title,
        url: row.url,
        takeaway: row.takeaway,
      })),
    quote: quote
      ? { quote: quote.quote, name: quote.name, role: quote.role, company: quote.company }
      : null,
  };
}
