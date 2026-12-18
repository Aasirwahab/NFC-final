import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { businessFallback, ProspectShowcase } from '@/app/c/[code]/showcase';

const business = {
  companyName: 'BuildRite',
  services: [
    'Scaffold inspections',
    ' ',
    'Hi-vis workwear',
    'Scaffold inspections',
    'Site audits',
    'Extra',
  ],
  website: 'https://www.buildrite.co.uk/',
};
const empty = { items: [], quote: null };

describe('business fallback when there is no showcase', () => {
  it('shows up to three distinct services and the website hostname, unlinked', () => {
    const html = renderToStaticMarkup(<ProspectShowcase showcase={empty} business={business} />);
    expect(html).toContain('id="about"');
    expect(html).toContain('About BuildRite');
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).toContain('Site audits');
    expect(html).not.toContain('Extra');
    expect(html).toContain('buildrite.co.uk');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('id="portfolio"');
  });

  it('renders nothing without public business details', () => {
    expect(renderToStaticMarkup(<ProspectShowcase showcase={empty} />)).toBe('');
    expect(
      renderToStaticMarkup(
        <ProspectShowcase
          showcase={empty}
          business={{ companyName: 'X', services: [], website: null }}
        />,
      ),
    ).toBe('');
    expect(businessFallback({ companyName: ' ', services: ['A'], website: null })).toBeNull();
  });
});

describe('portfolio visibility', () => {
  it('names the business and counts the pieces of work', () => {
    const html = renderToStaticMarkup(
      <ProspectShowcase
        business={business}
        showcase={{
          items: [
            {
              id: 'a',
              kind: 'link',
              title: 'Case study',
              url: 'https://example.org/a',
              takeaway: null,
            },
          ],
          quote: { quote: 'On time', name: null, role: null, company: null },
        }}
      />,
    );
    expect(html).toContain('id="portfolio"');
    expect(html).toContain('Work from BuildRite');
    expect(html).toContain(' · 2');
    expect(html).not.toContain('id="about"');
  });

  it('keeps the plain Portfolio caption without a business', () => {
    const html = renderToStaticMarkup(
      <ProspectShowcase
        showcase={{ items: [], quote: { quote: 'Great', name: null, role: null, company: null } }}
      />,
    );
    expect(html).toContain('Portfolio');
    expect(html).not.toContain(' · ');
  });
});
