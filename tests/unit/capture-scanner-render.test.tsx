import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { EditPage } from '@/app/(app)/sessions/[id]/edit/edit-page';
vi.mock('@/app/(app)/sessions/[id]/edit/edit-page', { spy: true });
import { sameDraft } from '@/lib/capture/draft';
import { apiSend } from '@/lib/http/client';
import type { Row } from '@/lib/db/types';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

vi.mock('@/lib/capture/draft', { spy: true });
vi.mock('@/lib/http/client', { spy: true });

const session: Partial<Row<'sessions'>> = {
  id: 'capture-test',
  card_id: null,
  details_completed_at: '2026-12-10T09:00:00Z',
  problems: [],
  registered_at: '2026-12-10T09:00:00Z',
  event_sequence_number: 1,
};

afterEach(() => vi.clearAllMocks());

it('saves a dirty carded lead with a conversation before showing Their page', async () => {
  vi.mocked(sameDraft).mockReturnValueOnce(false).mockReturnValueOnce(false);
  const saved = Promise.withResolvers<{ session: { details_revision: number } }>();
  vi.mocked(apiSend).mockReturnValueOnce(saved.promise);
  renderToStaticMarkup(
    <DetailsForm
      session={
        {
          ...session,
          card_id: 'card',
          custom_problems: 'Late deliveries',
          prospect_email: 'ada@example.com',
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
  vi.mocked(EditPage).mock.calls[0]![0].onClick();
  expect(apiSend).toHaveBeenCalledWith(
    '/api/sessions/capture-test',
    'PATCH',
    expect.objectContaining({ custom_problems: 'Late deliveries' }),
    expect.any(Object),
  );
  expect(push).not.toHaveBeenCalled();
  saved.resolve({ session: { details_revision: 1 } });
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/sessions/capture-test/preview'));
});

it('never leaves for Their page with unsaved edits and no conversation to save', () => {
  vi.mocked(sameDraft).mockReturnValue(false);
  renderToStaticMarkup(
    <DetailsForm
      session={{ ...session, card_id: 'card' } as Row<'sessions'>}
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
  vi.mocked(EditPage).mock.calls[0]![0].onClick();
  expect(apiSend).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  vi.mocked(sameDraft).mockReset();
});

describe('capture scanner', () => {
  it.each([
    [false, 'Scan LinkedIn or contact QR'],
    [true, 'Scan card, badge or LinkedIn QR'],
  ])('offers the scan types available when card reading is %s', (scanEnabled, label) => {
    const html = renderToStaticMarkup(
      <DetailsForm
        session={session as Row<'sessions'>}
        niches={[]}
        fallbackProblems={[]}
        eventName={null}
        cardCode=""
        events={[]}
        lookupEnabled={false}
        scanEnabled={scanEnabled}
        aiEnabled={false}
        justRegistered={false}
      />,
    );
    expect(html).toContain(label);
    expect(html).not.toContain('capture="environment"');
    expect(html.match(/type="file"/g)).toHaveLength(1);
    expect(html).toMatch(/video.*Start camera.*Type it.*Photos.*Speak or type.*Only you/s);
  });
});
