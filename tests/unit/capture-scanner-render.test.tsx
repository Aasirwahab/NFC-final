import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { LeadTabs } from '@/app/(app)/sessions/[id]/lead-tabs';
import { sameDraft } from '@/lib/capture/draft';
import { apiSend } from '@/lib/http/client';
import type { Row } from '@/lib/db/types';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/app/(app)/sessions/[id]/lead-tabs', { spy: true });
vi.mock('@/lib/capture/draft', { spy: true });
vi.mock('@/lib/http/client', { spy: true });

const session: Partial<Row<'sessions'>> = {
  id: 'capture-test',
  card_id: null,
  problems: [],
  registered_at: '2026-12-10T09:00:00Z',
  event_sequence_number: 1,
};

afterEach(() => vi.clearAllMocks());

it('saves a dirty carded lead with a conversation before showing Their page', async () => {
  vi.mocked(sameDraft).mockReturnValueOnce(false).mockReturnValueOnce(false);
  vi.mocked(apiSend).mockResolvedValueOnce({});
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
  const preview = vi.mocked(LeadTabs).mock.calls[0]?.[0].onPreview;
  expect(preview?.()).toBe(true);
  expect(apiSend).toHaveBeenCalledWith(
    '/api/sessions/capture-test',
    'PATCH',
    expect.objectContaining({ custom_problems: 'Late deliveries' }),
    expect.any(Object),
  );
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
  const preview = vi.mocked(LeadTabs).mock.calls.at(-1)?.[0].onPreview;
  expect(preview?.()).toBe(true);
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
    // The accessible name is the visible label at each width (label-in-name); display:none hides the other span.
    if (scanEnabled) {
      expect(html).not.toContain('aria-label="Scan card');
      expect(html).toContain('Scan card or QR');
    }
    expect(html).toContain('capture="environment"');
    expect(html).toMatch(
      /Details<\/a>.*Their page<\/a>.*Connect a card.*Name.*Company.*WhatsApp or phone.*What did they raise\?.*Private note.*Shown to them/,
    );
    expect(html).toContain('New lead');
  });
});
