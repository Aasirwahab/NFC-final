import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import type { Row } from '@/lib/db/types';
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
function revisited(extra: Partial<Row<'sessions'>>) {
  return renderToStaticMarkup(
    <DetailsForm
      session={
        {
          id: 'capture-test',
          status: 'active',
          card_id: 'card',
          problems: [],
          registered_at: '2026-12-10T09:00:00Z',
          event_sequence_number: 1,
          ...extra,
        } as Row<'sessions'>
      }
      niches={[]}
      fallbackProblems={[]}
      eventName={null}
      cardCode="ABCDEFGH"
      events={[]}
      lookupEnabled={false}
      scanEnabled={false}
      aiEnabled={false}
      justRegistered={false}
    />,
  );
}
it('offers a stock return after reopening a blank registration', () =>
  expect(revisited({})).toContain('Put this card back in stock'));
it.each([
  { view_count: 1 },
  { prospect_name: 'Sam' },
  { prospect_submitted_email: 'demo@example.com' },
  { details_completed_at: '2026-12-10T09:00:00Z' },
  { erasure_requested_at: '2026-12-10T09:00:00Z' },
  { status: 'voided' },
])('protects occupied or unavailable cards %o', (extra) =>
  expect(revisited(extra)).not.toContain('Put this card back in stock'),
);
