import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import {
  firstUsable,
  contactChange,
  destinationFor,
  promote,
  tomorrow,
} from '@/app/(app)/sessions/[id]/edit/session-layout';
import { primaryProblem } from '@/lib/domain/pitch';
import type { Row } from '@/lib/db/types';
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
it('keeps both addresses when changing the primary contact', () => {
  expect(contactChange('07777777777', 'a@example.org', '07777777777')).toEqual({
    phone: '07777777777',
    email: 'a@example.org',
  });
  expect(contactChange('0777', 'a@example.org', '')).toEqual({
    phone: '0777',
    email: 'a@example.org',
  });
  expect(contactChange('jo', 'jo@ex', '')).toEqual({ phone: '', email: 'jo' });
});
it('makes the promoted topic lead without changing the stored list', () => {
  const list = ['first', 'second', 'third'];
  const problems = promote(list, 1);
  expect(primaryProblem({ problems, customProblems: 'other' })).toBe('second');
  expect(list[0]).toBe('first');
  expect(promote(list, 0)).toEqual(list);
});
it.each([
  ['?tab=follow#company', 'company'],
  ['?tab=details#connect-card', 'connect-card'],
  ['?recovery=linkedin', 'linkedin'],
  ['?tab=page', 'page'],
  ['?reminder=version', 'follow'],
  ['?tab=details#email', 'email'],
  ['#website', 'website'],
  ['', ''],
])('resolves %s', (url, id) =>
  expect(destinationFor(new URL('https://test.invalid/' + url))).toBe(id),
);
it('sets the next calendar day across year boundaries', () =>
  expect(tomorrow(new Date(2026, 11, 31, 23))).toEqual(new Date(2027, 0, 1, 9)));
function screen(done: boolean, showPitch = true) {
  return renderToStaticMarkup(
    <DetailsForm
      session={
        {
          id: 'id',
          problems: [],
          prospect_name: '王小明',
          details_completed_at: done ? '2026-01-01' : null,
          memorable_info: 'private-marker',
        } as unknown as Row<'sessions'>
      }
      niches={[]}
      fallbackProblems={[]}
      eventName="Unsorted"
      cardCode=""
      events={[]}
      lookupEnabled={false}
      scanEnabled={false}
      aiEnabled={false}
      justRegistered={false}
      lead="progress-marker"
      reach="draft-marker"
      showPitch={showPitch}
      pitch="Old written pitch."
      canRewrite
      pageOffer={{ headline: 'Your next chef in 14 days', price: 'From £900 per hire' }}
      live
    />,
  );
}
it('orders two capture steps and the entry actions', () => {
  const html = screen(false);
  expect(html).toMatch(
    /Who\?.*Start camera.*LinkedIn link.*Type it.*Photos.*What did you talk about\?.*Speak or type.*Only you.*Your own/s,
  );
  expect(html).not.toContain('Call now');
});
it('puts progress, page, follow-up and private context in reading order', () => {
  const html = screen(true);
  expect(html).toMatch(
    /王小明.*progress-marker.*Edit page.*draft-marker.*Talked about.*private-marker.*How to reach them.*Edit details/s,
  );
  expect(html).not.toContain('aria-label="Lead"');
  expect(html).not.toContain('What happens next');
  expect(html.indexOf('id="more"')).toBeLessThan(html.indexOf('id="connect-card"'));
});

it('shows the offer, its price and its own actions in place of pitch tools', () => {
  const html = screen(true, false);
  expect(html).toMatch(
    /Their page is live.*Your next chef in 14 days.*From £900 per hire.*See their page.*Edit offer/,
  );
  expect(html).toContain('href="/sessions/id/preview"');
  expect(html).toContain('href="/settings/portfolio#offers"');
  const page = html.split('id="page"')[1]?.split('</section>')[0];
  expect(page).not.toMatch(/Old written pitch|Shorter|Longer|Edit page/);
  expect(html.split('id="page"')[0]).not.toContain('Unsorted');
  expect(screen(true)).toContain('Old written pitch.');
});

it('skips search-only and missing targets in rep order', () => {
  const channels = ['linkedin', 'whatsapp', 'email'] as const;
  expect(firstUsable(channels, (c) => c === 'email')).toBe('email');
  expect(firstUsable(channels, (c) => c !== 'linkedin')).toBe('whatsapp');
  expect(firstUsable(channels, () => false)).toBeNull();
});
it('preserves a previously supplied channel when adding the other', () => {
  expect(contactChange('a@example.org', '', '555-1234')).toEqual({
    email: 'a@example.org',
    phone: '555-1234',
  });
  expect(contactChange('b@example.org', 'a@example.org', '555-1234')).toEqual({
    email: 'b@example.org',
    phone: '555-1234',
  });
  expect(contactChange('555.123.4567', 'a@example.org', '')).toEqual({
    email: 'a@example.org',
    phone: '555.123.4567',
  });
});
it('does not drop a short number on paste', () => {
  expect(contactChange('jo@example.org', '', '12345')).toEqual({
    email: 'jo@example.org',
    phone: '12345',
  });
});

it.each([
  ['typed over a number', '5551234567', ['a', 'al', 'al@', 'al@b.co', 'al@b.com'], '', 'al@b.com'],
  ['starting with digits', '', ['1234567', '1234567@', '1234567@b.co'], '', '1234567@b.co'],
])('keeps an address %s', (_, start, typed, phone, email) => {
  let now = { phone: start, email: '' };
  for (const value of typed) {
    now = contactChange(value, now.email, now.phone);
    expect(now.phone || now.email).toBe(value);
  }
  expect(now).toEqual({ phone, email });
});
it('does not write half an address over a stored email', () => {
  const now = contactChange('5551234567x', 'a@example.org', '5551234567');
  expect(now).toEqual({ phone: '5551234567x', email: 'a@example.org' });
  expect(contactChange('5551234567', now.email, now.phone).email).toBe('a@example.org');
});
