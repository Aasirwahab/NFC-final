import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { example } from '@/app/sample-follow-up/example';
import { ProspectView } from '@/app/c/[code]/prospect-view';
import type { ProspectResolved } from '@/lib/db/landing';
vi.mock('@/lib/env', () => ({ env: { CHAT_ENABLED: true } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const mail = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: mail }));
const render = (over: Partial<ProspectResolved> = {}, preview = false) =>
  renderToStaticMarkup(
    <ProspectView
      resolved={{
        ...example,
        code: 'ABCDEFGH',
        session: {
          ...example.session,
          first_viewed_at: '2020-01-01',
          prospect_name: 'Private',
          custom_problems: 'Private',
        },
        view: { state: 'completed', pitch: 'Private' },
        ...over,
      }}
      preview={preview}
    />,
  );
it('offers a direct example, steps, proof, email and booking in order', () => {
  const html = render();
  let index = -1;
  for (const line of [
    'You met at',
    'Take lunch',
    'From £49',
    'Try the example',
    'How it works',
    'Priya',
    'Keep the price and example',
    'Pick a time',
    'LinkedIn',
    'Ask Alex',
    'Remove my details',
  ]) {
    expect(html.indexOf(line), line).toBeGreaterThan(index);
    index = html.indexOf(line);
  }
  expect(html).not.toContain('Private');
  expect(html).toContain('href="https://example.com/order"');
});
it.each(['李晓明', 'ليلى أحمد', 'A'.repeat(100)])(
  'shows %s and the direct vCard before asking',
  (fullName) => {
    const html = render({
      session: example.session,
      rep: { ...example.rep, fullName, photoUrl: 'https://example.com/photo.jpg' },
    });
    expect(html).toContain(fullName);
    expect(html).toContain('photo.jpg');
    expect(html).toContain('href="/c/ABCDEFGH/contact"');
    expect(html).not.toMatch(/<form|Saved|You met at/);
  },
);
it('omits missing parts and uncredited quotes', () => {
  const html = render({
    offer: { ...example.offer!, price: null, example: null },
    showcase: { items: [], quote: { ...example.showcase.quote!, name: null } },
  });
  expect(html).not.toMatch(/£49|Try the example|lunch calls/);
  expect(html).toContain('Keep the steps');
});
it('shows the stand only when held or without an offer', () => {
  for (const html of [render({ held: true }), render({ offer: null })]) {
    expect(html).not.toMatch(/preparing|Private|£49|<form/);
    expect(html).toContain('Remove my details');
  }
});
it('keeps booking, preview and unavailable email truthful', () => {
  expect(render({ booked: true })).not.toMatch(/Pick a time|<form/);
  expect(render({}, true)).not.toMatch(/<form|href="https:|href="\/c\//);
  mail.mockReturnValueOnce(false);
  const html = render();
  expect(html).toContain('Want Alex to get back to you?');
  expect(html).not.toContain('sends it');
});

import { readFileSync } from 'node:fs';
import { OfferPage } from '@/app/c/[code]/offer-page';
import { ExampleLink, emailReceipt } from '@/app/c/[code]/offer-actions';
vi.mock('@/app/c/[code]/visit-mark', () => ({ VisitMark: () => <span>visit marker</span> }));
it('confirms a saved address without promising delivery already happened', () => {
  expect(emailReceipt('Alex', false)).toBe('Please try again later.');
  expect(emailReceipt('Alex', false, true)).toBe('Alex has your email and will send it.');
});
it('skips visit recording on sessionless portfolios', () => {
  expect(
    renderToStaticMarkup(
      <OfferPage
        resolved={{
          ...example,
          audience: 'owner',
          sessionId: null,
          ownerId: 'owner',
          cardId: 'card',
          cardStatus: 'available',
          unverified: false,
        }}
      />,
    ),
  ).not.toContain('visit marker');
  expect(render()).toContain('visit marker');
});
it('leaves consent out of the fuller form note', () => {
  expect(readFileSync('app/c/[code]/prospect-request.tsx', 'utf8')).not.toMatch(
    /note:\s*requestConsent/,
  );
});
it('hides copies for known and submitted Phone Card contacts', () => {
  for (const screenQr of [true, undefined] as const)
    expect(
      renderToStaticMarkup(
        <OfferPage
          contactKnown
          resolved={{
            ...example,
            screenQr,
            session: { ...example.session, first_viewed_at: '2020-01-01' },
          }}
        />,
      ),
    ).not.toContain('Your email');
});
it.each(['dropped', 'replied'] as const)('hides copies when %s', (followup_outcome) => {
  expect(
    render({ session: { ...example.session, first_viewed_at: '2020-01-01', followup_outcome } }),
  ).not.toContain('Your email');
});
it('hides copies for an open request', () =>
  expect(render({ asked: true })).not.toContain('Your email'));
it('puts the booking receipt immediately after the header before the headline', () => {
  expect(render({ booked: true })).toMatch(
    /<\/header><p[^>]*>You’re booked in with Alex\.<\/p><section[^>]*><h1/,
  );
});
it('limits both later header lines to two rows with ellipsis', () => {
  expect(readFileSync('app/c/[code]/offer.module.css', 'utf8')).toMatch(
    /\.me b,\s*\.me small\s*\{(?=[^}]*overflow: hidden)(?=[^}]*-webkit-line-clamp: 2)(?=[^}]*display: -webkit-box)/,
  );
});
it.each([false, true])('shortens Ask only beyond twelve characters (preview %s)', (preview) => {
  const ask = (fullName: string) => render({ rep: { ...example.rep, fullName } }, preview);
  expect(ask('ABCDEFGHIJKL')).toContain('Ask ABCDEFGHIJKL');
  expect(ask('ABCDEFGHIJKLM')).toMatch(/Ask<\/button>/);
});

it('opens a lead page in the later stage on its first visit', () => {
  const html = render({ leadPage: true, session: { ...example.session, first_viewed_at: null } });
  expect(html).toContain('How it works');
  expect(html).toContain('Pick a time');
});

it('shows what the rep does, proof, booking and a one-box ask without an offer', () => {
  const html = render({ leadPage: true, offer: null });
  for (const text of [example.business!.tagline!, 'Priya', 'Pick a time', 'Your email']) {
    expect(html).toContain(text);
  }
});

it('records an example click through the page event endpoint and leaves previews silent', async () => {
  const client = await import('@/lib/http/client');
  const send = vi.spyOn(client, 'apiSend').mockResolvedValue({ ok: true });
  try {
    const link = (href?: string) =>
      ExampleLink({
        code: 'ABCDEFGH',
        href,
        className: 'example',
        children: 'Try the example',
      });
    link('https://example.com/demo').props.onClick();
    expect(send).toHaveBeenCalledExactlyOnceWith('/api/landing/ABCDEFGH/example-opened', 'POST');
    expect(link().props.onClick).toBeUndefined();
  } finally {
    send.mockRestore();
  }
});
