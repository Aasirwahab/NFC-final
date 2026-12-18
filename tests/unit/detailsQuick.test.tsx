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
it('keeps manual shortcuts before scanning and provides their destinations even without AI', () => {
  const html = revisited({});
  expect(html).toContain('aria-label="Enter details manually"');
  expect(html.indexOf('Enter details manually')).toBeLessThan(
    html.indexOf('Scan LinkedIn or contact QR'),
  );
  for (const id of ['name', 'email', 'linkedin', 'quick-note'])
    expect(html).toContain('id="' + id + '"');
  expect(html).toContain('Email, LinkedIn &amp; website');
  expect(html).toContain('Save &amp; done');
});
