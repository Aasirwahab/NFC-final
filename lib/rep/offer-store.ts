import 'server-only';

import { serviceClient } from '@/lib/db/service';
import { type OfferCard, type OfferFields } from './offer-fields';

/** The prospect-page branch owns headline, price and is_default on playbook_entries. */
export async function loadOffers(userId: string) {
  const base = serviceClient().from('playbook_entries');
  const { data, error } = await base
    .select('problem, headline, price, resource_url, checks, is_default')
    .eq('user_id', userId)
    .order('created_at')
    .order('id')
    .overrideTypes<
      {
        problem: string;
        headline: string | null;
        price: string | null;
        resource_url: string | null;
        checks: string[];
        is_default: boolean;
      }[],
      { merge: false }
    >();

  if (error?.code === '42703' || error?.code === 'PGRST204') {
    const legacy = await base
      .select('problem, checks, resource_url')
      .eq('user_id', userId)
      .order('created_at')
      .order('id');
    if (legacy.error) throw new Error('Could not load topics.');
    return {
      available: false,
      cards: legacy.data.map(({ problem, checks, resource_url }) => ({
        topic: problem,
        headline: '',
        price: '',
        example: resource_url ?? '',
        steps: checks,
        isDefault: false,
      })),
    };
  }
  if (error) throw new Error('Could not load offers.');
  const cards: OfferCard[] = data.map((row) => ({
    topic: row.problem,
    headline: row.headline ?? '',
    price: row.price ?? '',
    example: row.resource_url ?? '',
    steps: row.checks,
    isDefault: row.is_default,
  }));
  return { available: true, cards };
}

export async function writeOffers(
  userId: string,
  offers: { cards: OfferFields[]; defaultTopic?: string },
  topics?: string[],
  batch?: { cards?: OfferFields[] },
) {
  if (!topics && !offers.cards.length && !offers.defaultTopic) return 'saved';
  const cards = offers.cards.map((card) => ({ ...card, steps: card.steps.filter(Boolean) }));
  if (batch) {
    batch.cards = cards;
    return 'saved';
  }
  const { error } = await serviceClient().rpc('save_rep_offers', {
    p_user_id: userId,
    p_cards: cards,
    p_default: offers.defaultTopic ?? null,
    p_topics: topics ?? null,
  });
  if (error?.code === '42703' || error?.code === 'PGRST204') return 'unavailable';
  return error ? 'failed' : 'saved';
}

export async function removeOfferTopic(userId: string, id: string): Promise<boolean> {
  const db = serviceClient();
  const { error } = await db.rpc('save_rep_offers', {
    p_user_id: userId,
    p_cards: [],
    p_default: null,
    p_topics: null,
    p_remove: id,
  });
  if (error?.code !== '42703' && error?.code !== 'PGRST204') return !error;
  const legacy = await db.from('playbook_entries').delete().eq('id', id).eq('user_id', userId);
  return !legacy.error;
}
