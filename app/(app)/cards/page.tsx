import { LEAD_IDENTITY_COLUMNS, withLeadIdentity } from '@/lib/domain/lead-label';
import { readMany } from '@/lib/db/read';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import { SetupHeading } from '../settings/setup-elements';
import styles from '../signal.module.css';
import { CardsOverview } from './cards-overview';
import { PageSlide } from '../page-slide';

export const metadata = { title: 'NFC cards' };
export const dynamic = 'force-dynamic';

async function listPhysicalCards(db: ReturnType<typeof serviceClient>, userId: string) {
  const pageSize = 1000;
  const page = async (offset: number) =>
    readMany(
      'rep cards read',
      await db
        .from('cards')
        .select(
          `code, status, verified_at, sessions!sessions_card_id_fkey(id, prospect_name, prospect_company, ${LEAD_IDENTITY_COLUMNS})`,
        )
        .eq('user_id', userId)
        .is('screen_issued_at', null)
        .eq('lead_page', false)
        .eq('sessions.user_id', userId)
        .eq('sessions.status', 'active')
        .is('sessions.erasure_requested_at', null)
        .order('registered_at', { referencedTable: 'sessions', ascending: false })
        .order('code')
        .range(offset, offset + pageSize - 1),
    );

  const cards = await page(0);
  for (let size = cards.length; size === pageSize;) {
    const next = await page(cards.length);
    cards.push(...next);
    size = next.length;
  }
  return cards;
}

export default async function CardsPage() {
  const rep = await requireRep();
  const db = serviceClient();

  const [batchResult, cards] = await Promise.all([
    db
      .from('card_batches')
      .select('id, label, size, created_at')
      .eq('user_id', rep.userId)
      .order('created_at', { ascending: false }),
    listPhysicalCards(db, rep.userId),
  ]);

  return (
    <PageSlide>
      <div className={styles.cardsScreen}>
        <SetupHeading>NFC cards</SetupHeading>
        <CardsOverview
          batches={readMany('rep card batches read', batchResult)}
          cards={cards.map(({ code, status, verified_at, sessions }) => ({
            code,
            status,
            verified: Boolean(verified_at),
            session: sessions[0] ? withLeadIdentity(sessions[0]) : null,
          }))}
        />
      </div>
    </PageSlide>
  );
}
