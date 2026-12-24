import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/font/google', () => ({ Space_Grotesk: () => ({ variable: 'space-grotesk' }) }));

import HelpPage from '@/app/(marketing)/help/page';
import TermsPage from '@/app/(marketing)/terms/page';
import NotFound from '@/app/not-found';

it('offers ten answers and one contact route', () => {
  const html = renderToStaticMarkup(<HelpPage />);
  expect(html.match(/<summary>/g)).toHaveLength(10);
  expect(html.match(/href="mailto:/g)).toHaveLength(1);
});

it('identifies the terms as a legal draft and leaves the registered name open', () => {
  const html = renderToStaticMarkup(<TermsPage />);
  expect(html).toContain('Draft for legal review.');
  expect(html).toMatch(/Registered company name.*to be confirmed/);
  expect(html).toContain('href="/privacy"');
});

it('shows a branded return path on the global 404', () => {
  const html = renderToStaticMarkup(<NotFound />);
  expect(html).toContain('INSIGNAR');
  expect(html).toContain('Page not found');
  expect(html).toContain('Back to home');
  expect(html).toContain('href="/"');
});
