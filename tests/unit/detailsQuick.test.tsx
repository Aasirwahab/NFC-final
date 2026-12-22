import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import type { Row } from '@/lib/db/types';
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
function revisited(extra: Partial<Row<'sessions'>>, lookupEnabled = false, recoverySearch = false) {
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
      lookupEnabled={lookupEnabled}
      scanEnabled={false}
      aiEnabled={false}
      justRegistered={false}
      recoverySearch={recoverySearch}
    />,
  );
}
it('keeps manual fields and quick access without AI', () => {
  const html = revisited({});
  expect(html).toMatch(/Start camera.*LinkedIn link.*Type it.*Photos.*>Save</s);
  for (const id of ['name', 'email', 'company', 'linkedin', 'phone', 'website', 'quick-note'])
    expect(html).toContain('id="' + id + '"');
});
it('shows the missing contact reminder when a saved lead is reopened', () => {
  expect(
    revisited({
      prospect_name: 'Ada Example',
      prospect_website: 'ada.example',
      details_completed_at: '2026-12-10T09:00:00Z',
    }),
  ).toContain('No contact details yet');
});

it.each([
  { prospect_submitted_email: 'ada@example.com' },
  { prospect_submitted_phone: '+44 7700 900123' },
])('counts a contact channel provided by the prospect', (submitted) => {
  expect(
    revisited({
      ...submitted,
      prospect_name: 'Ada Example',
      details_completed_at: '2026-12-10T09:00:00Z',
    }),
  ).not.toContain('No contact details yet');
});

it('offers an explicit repeat search next to an empty LinkedIn field on a saved lead', () => {
  const saved = {
    prospect_name: '王小明',
    details_completed_at: '2026-12-10T09:00:00Z',
  };
  const html = revisited(saved, true);
  expect(html).toMatch(
    /<label[^>]*for="linkedin"[^>]*>LinkedIn<\/label>.*?Search again<\/button>.*?id="linkedin"/,
  );
  expect(
    revisited({ ...saved, linkedin_url: 'https://www.linkedin.com/in/fictional' }, true),
  ).not.toContain('Search again');
});

it('keeps a repeat search on an unfinished capture opened from the evening list', () => {
  const unfinished = { prospect_name: '王小明' };
  expect(revisited(unfinished, true)).not.toContain('Search again');
  expect(revisited(unfinished, true, true)).toContain('Search again');
});
