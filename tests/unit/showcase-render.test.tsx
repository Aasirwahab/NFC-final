import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProspectShowcase } from '@/app/c/[code]/showcase';

const item = (over: object) => ({
  id: crypto.randomUUID(),
  kind: 'link' as const,
  title: 'Case study',
  url: 'https://www.example.com/x',
  takeaway: null,
  ...over,
});

describe('ProspectShowcase', () => {
  it('renders nothing when there are no items and no quote', () => {
    expect(renderToStaticMarkup(<ProspectShowcase showcase={{ items: [], quote: null }} />)).toBe(
      '',
    );
  });

  it('shows the takeaway above the media, opens in a new tab, and never embeds', () => {
    const html = renderToStaticMarkup(
      <ProspectShowcase
        showcase={{
          items: [
            item({
              kind: 'video',
              title: 'Demo',
              url: 'https://youtu.be/a',
              takeaway: 'Saved 4 hours a week',
            }),
            item({ kind: 'document', title: 'Report', url: 'https://x.co/a.pdf' }),
            item({ kind: 'photo', title: null, url: 'https://x.co/a.jpg' }),
            item({ kind: 'photo', title: 'Site', url: 'https://x.co/b.jpg' }),
            item({}),
          ],
          quote: { quote: 'Brilliant', name: 'Sam', role: 'Owner', company: 'Acme' },
        }}
      />,
    );
    expect(html).toContain('Showcase');
    expect(html.indexOf('Saved 4 hours a week')).toBeLessThan(html.indexOf('Demo'));
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('PDF · open');
    expect(html).toContain('example.com');
    expect(html).toContain('alt=""');
    expect(html).toContain('alt="Site"');
    expect(html).toContain('Sam · Owner · Acme');
    expect(html).not.toContain('<iframe');
    // The two photos share one strip.
    expect(html.match(/<ul/g)).toHaveLength(1);
  });

  it('shows a quote alone, without a byline when none is given', () => {
    const html = renderToStaticMarkup(
      <ProspectShowcase
        showcase={{ items: [], quote: { quote: 'Great', name: null, role: null, company: null } }}
      />,
    );
    expect(html).toContain('Great');
    expect(html).not.toContain('figcaption');
  });
});
