import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/service', () => ({ serviceClient: vi.fn() }));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => false }));
vi.mock('@/app/(app)/sessions/[id]/edit/remove-about-them', () => ({
  RemoveAboutThem: () => <button>Not them</button>,
}));
vi.mock('@/app/(app)/sessions/[id]/edit/confirm-about-them', () => ({
  ConfirmAboutThem: () => <button>Yes, that&apos;s them</button>,
}));
const loadLeadFacts = vi.fn();
vi.mock('@/lib/enrich/person/store', () => ({ loadLeadFacts: (id: string) => loadLeadFacts(id) }));

import { AboutThem } from '@/app/(app)/sessions/[id]/edit/about-them';

const URL_OK = 'https://www.linkedin.com/in/sam-example';
const found = (url: string) => ({
  facts: { title: null, company: null, headline: 'Head of Operations', roles: [], country: null },
  fetchedAt: null,
  usedForPitch: false,
  profileName: 'Sam Example',
  url,
});
const render = async () => renderToStaticMarkup(await AboutThem({ sessionId: 's' }));

// Tests only read the href; nothing here loads linkedin.com.
describe('About them: View on LinkedIn', () => {
  beforeEach(() => loadLeadFacts.mockReset());

  it('keeps a matched photo when text facts are empty', async () => {
    const row = found(URL_OK);
    loadLeadFacts.mockResolvedValue({
      ...row,
      facts: { ...row.facts, headline: null, photoUrl: 'https://media.licdn.com/example.jpg' },
    });
    expect(await render()).toContain('LinkedIn photo of Sam Example');
  });
  it('links to the stored profile in a new tab, between the facts and the buttons', async () => {
    loadLeadFacts.mockResolvedValue(found(URL_OK));
    const html = await render();
    expect(html).toContain(`href="${URL_OK}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('min-h-11');
    expect(html).toContain('View on LinkedIn ↗');
    const at = (s: string) => html.indexOf(s);
    expect(at('Head of Operations')).toBeLessThan(at('View on LinkedIn'));
    expect(at('View on LinkedIn')).toBeLessThan(at('Yes, that'));
    expect(at('Yes, that')).toBeLessThan(at('Not them'));
  });

  it.each([
    'http://www.linkedin.com/in/sam',
    'https://evil.test/in/sam',
    'https://www.linkedin.com/company/acme',
    'javascript:alert(1)',
    '',
  ])('renders no link for the unsafe URL %j', async (url) => {
    loadLeadFacts.mockResolvedValue(found(url));
    const html = await render();
    expect(html).not.toContain('View on LinkedIn');
    expect(html).not.toContain('<a ');
  });

  it('exists only in the rep card, never on a prospect-facing file', () => {
    const root = join(__dirname, '..', '..');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
      });
    const hits = ['app', 'components', 'lib']
      .filter((d) => {
        try {
          return statSync(join(root, d)).isDirectory();
        } catch {
          return false;
        }
      })
      .flatMap((d) => walk(join(root, d)))
      .filter((f) => readFileSync(f, 'utf8').includes('View on LinkedIn'))
      .map((f) => f.slice(root.length + 1).replaceAll('\\', '/'));
    expect(hits).toEqual(['app/(app)/sessions/[id]/edit/about-them.tsx']);
  });
});

describe('About them: states when nothing is shown', () => {
  it('says so when lookups are off and the lead has a LinkedIn link', async () => {
    loadLeadFacts.mockResolvedValue(null);
    const html = renderToStaticMarkup(await AboutThem({ sessionId: 's', linkedinUrl: URL_OK }));
    expect(html).toContain('switched off');
  });
  it('stays empty with no LinkedIn link', async () => {
    loadLeadFacts.mockResolvedValue(null);
    expect(await AboutThem({ sessionId: 's' })).toBeNull();
  });
});
