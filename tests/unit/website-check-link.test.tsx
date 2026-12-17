import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { WebsiteCheck, websiteFieldHref } from '@/app/(app)/sessions/[id]/preview/website-check';

describe('website check links', () => {
  it('open the Details tab at the website field', () => {
    expect(websiteFieldHref('abc')).toBe('/sessions/abc/edit?tab=details#website');
    for (const domain of [null, 'bloom.co.uk']) {
      const html = renderToStaticMarkup(<WebsiteCheck sessionId="abc" domain={domain} />);
      expect(html).toContain('href="/sessions/abc/edit?tab=details#website"');
    }
  });
});
