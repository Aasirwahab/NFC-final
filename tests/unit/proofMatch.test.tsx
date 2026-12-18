import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ShowcaseItem } from '@/lib/db/showcase';
import { ProspectShowcase, rankShowcaseItems } from '@/app/c/[code]/showcase';

const item = (id: string, title: string, takeaway: string | null = null): ShowcaseItem => ({
  id,
  kind: 'link',
  title,
  url: `https://example.com/${id}`,
  takeaway,
});

const items = [
  item('a', 'Brand refresh for a bakery'),
  item('b', 'Website redesign case study'),
  item('c', 'Onboarding automation', 'Cut customer onboarding time in half'),
];

describe('rankShowcaseItems', () => {
  it('keeps the rep order without context', () => {
    expect(rankShowcaseItems(items).map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(rankShowcaseItems(items, { topics: [], services: [] }).map((i) => i.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('puts topic matches first, then service matches, ties in rep order', () => {
    const ranked = rankShowcaseItems(items, {
      topics: ['Slow customer onboarding'],
      services: ['Website design'],
    });
    expect(ranked.map((i) => i.id)).toEqual(['c', 'b', 'a']);
  });

  it('keeps every item and drops repeated ids or urls', () => {
    const dup = [...items, { ...items[0]! }, { ...items[1]!, id: 'b2' }];
    const ranked = rankShowcaseItems(dup, { topics: ['bakery'], services: [] });
    expect(ranked.map((i) => i.id).sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('ProspectShowcase relevance', () => {
  it('reorders the rendered items, renders each once, and shows no context text', () => {
    const html = renderToStaticMarkup(
      <ProspectShowcase
        showcase={{ items: [...items, items[2]!], quote: null }}
        business={{ companyName: 'Acme', services: [], website: null }}
        relevance={{ topics: ['onboarding'], services: ['Zebracorn consulting'] }}
      />,
    );
    expect(html.indexOf('Onboarding automation')).toBeLessThan(html.indexOf('Brand refresh'));
    expect(html.match(/Onboarding automation/g)).toHaveLength(1);
    expect(html).toContain('Website redesign');
    expect(html).not.toContain('Zebracorn');
    expect(html).toContain('· 3');
  });
});
it('only links public services with matching published examples', () => {
  const html = renderToStaticMarkup(
    <ProspectShowcase
      showcase={{ items, quote: null }}
      business={{
        companyName: 'Example',
        services: ['Website design', 'Onboarding', 'Unavailable'],
        website: null,
      }}
    />,
  );
  expect(html).toContain('href="#work-b"');
  expect(html).toContain('id="work-b"');
  expect(html).toContain('href="#work-c"');
  expect(html).not.toContain('Unavailable');
});
