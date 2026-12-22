import { describe, expect, it } from 'vitest';
import { composeFollowupDraft } from '@/lib/followup/draft';
import { findCompanySite } from '@/lib/lookup/company';
import { findLinkedInProfile } from '@/lib/lookup/linkedin';
import { profileSearchable } from '@/lib/lookup/picker-state';
import { PLAN_PROMPT_VERSION, planPrompt } from '@/lib/enrich/prompts';
import type { Brief } from '@/lib/enrich/brief';
import type { SearchFn, SearchResult } from '@/lib/search/types';

const prof = (slug: string, title: string): SearchResult => ({
  url: `https://www.linkedin.com/in/${slug}`,
  title,
  snippet: '',
});

describe('T-109 lookup fixes', () => {
  it('shows no stranger as "Is this them?" when no name matches', async () => {
    const search: SearchFn = async () => [
      prof('a', 'Quinn Luevano - Founder - Vyral Market | LinkedIn'),
      prof('b', 'Quantane Thigpen - JetBlue | LinkedIn'),
    ];
    const found = await findLinkedInProfile({
      search,
      decision: null,
      name: 'Quorvane Teldrix',
      company: 'Brightwell Logistics',
    });
    expect(found.candidates).toEqual([]);
    expect(found.likelyUrl).toBeNull();
  });

  it('keeps a one-letter name difference (Zaid / Zaidh) and drops the namesakes', async () => {
    const search: SearchFn = async () => [
      prof('z', 'Zaidh Zameer - Founder - INSIGNAR | LinkedIn'),
      prof('m', 'Zayd Zameer Mohammed - Engineer | LinkedIn'),
      prof('q', 'Zaid Zamora - Teacher | LinkedIn'),
    ];
    const found = await findLinkedInProfile({
      search,
      decision: null,
      name: 'Zaid Zameer',
      company: 'INSIGNAR',
    });
    // Zayd Zameer is one letter off the typed first name, so it stays; Zaid Zamora is a stranger.
    expect(found.candidates.map((c) => c.url)).toEqual([
      'https://www.linkedin.com/in/z',
      'https://www.linkedin.com/in/m',
    ]);
  });

  it('runs the looser search even when the first wave used the whole wave time', async () => {
    const search: SearchFn = async (q) => {
      if (!q.startsWith('site:linkedin.com/in')) {
        await new Promise((r) => setTimeout(r, 200)); // slow first wave, cut off at waveMs
        return [];
      }
      return q.includes('"zameer" zaid') ? [prof('z', 'Zaidh Zameer - Founder | LinkedIn')] : [];
    };
    const found = await findLinkedInProfile({
      search,
      decision: null,
      name: 'Zaid Zameer',
      company: 'INSIGNAR',
      waveMs: 50,
    });
    expect(found.candidates.map((c) => c.url)).toEqual(['https://www.linkedin.com/in/z']);
  });

  it('searches a full name without a company, but not a first name alone', () => {
    expect(profileSearchable('Zaid Zameer', '')).toBe(true);
    expect(profileSearchable('Zaid', '')).toBe(false);
    expect(profileSearchable('Zaid', 'INSIGNAR')).toBe(true);
  });

  it('puts the verified company homepage first in the site picker', async () => {
    const search: SearchFn = async () => [
      { url: 'https://monzo.com.ph/', title: 'Monzo PH', snippet: '' },
      { url: 'https://monzoreviews.com/', title: 'Reviews', snippet: '' },
    ];
    const fetchPage = async (url: string) =>
      url === 'https://monzo.com/'
        ? { ok: true, body: '<html><title>Monzo bank</title><body>Monzo is a bank</body></html>' }
        : { ok: false, body: '' };
    const found = await findCompanySite({ search, decision: null, name: 'Monzo', fetchPage });
    expect(found.candidates[0]!.domain).toBe('monzo.com');
    expect(found.candidates.map((c) => c.domain)).toContain('monzo.com.ph');
    // Without a homepage that names the company, order is unchanged.
    const none = await findCompanySite({
      search,
      decision: null,
      name: 'Monzo',
      fetchPage: async () => ({ ok: false, body: '' }),
    });
    expect(none.candidates[0]!.domain).toBe('monzo.com.ph');
  });

  it('writes "your", not "their", in the LinkedIn draft', () => {
    const text = composeFollowupDraft({
      channel: 'linkedin',
      prospectName: 'Alex Test',
      repFullName: 'QA Rep',
      eventName: null,
      problem: 'Their sales team loses track of leads.',
      businessName: null,
    });
    expect(text).toContain('your sales team loses track of leads');
    expect(text).not.toMatch(/\btheir\b/i);
  });

  it('plan prompt forbids putting our call to action in the prospect’s mouth', () => {
    const { instructions } = planPrompt({
      prospect: {},
      problems: [],
      personFacts: [],
      facts: [],
    } as unknown as Brief);
    expect(instructions).toMatch(/Never attribute the salesperson's own call to action/);
    expect(PLAN_PROMPT_VERSION).toBe('plan-v3');
  });
});

describe('nameRelation: "Last, First" titles (luna review of 1204dc5)', () => {
  it('matches "Li, Wei" to Wei Li as close, keeps credentials, rejects strangers', async () => {
    const { nameRelation } = await import('@/lib/lookup/linkedin');
    expect(nameRelation('Wei Li', 'Li, Wei')).toBe('close');
    expect(nameRelation('Sarah Jones', 'Sarah Jones, CPA')).not.toBe('different');
    expect(nameRelation('Sarah Jones', 'Jones, CPA')).toBe('different');
    expect(nameRelation('Wei Li', 'Chen, Bo')).toBe('different');
  });
});
