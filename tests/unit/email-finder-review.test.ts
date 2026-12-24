import { expect, it } from 'vitest';
import { foundEmailDraft } from '@/lib/enrich/email/review';

it('opens a manual draft with the source, privacy notice and a way to stop', () => {
  const link = new URL(foundEmailDraft('sarah.lee@acme.test'));
  expect(link.protocol).toBe('mailto:');
  expect(link.pathname).toBe('sarah.lee@acme.test');
  expect(link.searchParams.get('body')).toContain('Anymail Finder');
  expect(link.searchParams.get('body')).toContain('reply and let me know');
  expect(link.searchParams.get('body')).toContain('https://insignar.com/privacy');
});
