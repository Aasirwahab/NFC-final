import { describe, expect, it } from 'vitest';
import type { DecisionClient } from '@/lib/decisions/client';
import { createDecisionClient } from '@/lib/decisions/client';
import { findLinkedInProfile, nameRelation, redactNames } from '@/lib/lookup/linkedin';
import type { SearchFn, SearchResult } from '@/lib/search/types';

/**
 * Regressions for the retrieval bugs found in the 2026-12-04 review (Codex + Antigravity):
 * a namesake from the plain search hid the scoped results; only the first five links were
 * scored; "formerly" anywhere blanked a current employer; non-Latin and compound names failed.
 */

const prof = (slug: string, title: string, snippet = ''): SearchResult => ({
  url: `https://www.linkedin.com/in/${slug}`,
  title,
  snippet,
});

/** Answers by query shape: the plain query and the site: query see different results. */
const byShape =
  (plain: SearchResult[], scoped: SearchResult[], loose: SearchResult[] = []): SearchFn =>
  async (query) =>
    query.startsWith('site:') ? (query.includes('" "') ? scoped : loose) : plain;

/** Same company when the (name-free) text names the target's first word. */
const judge: DecisionClient = {
  yes: async () => null,
  pick: async ({ state }) => {
    const target = (state.match(/Target company: (.+?)\. Text from/)?.[1] ?? '').toLowerCase();
    const text = (state.split('Text from')[1] ?? '').toLowerCase();
    const word = target.split(/\s+/)[0] ?? '';
    const same = word.length > 2 && text.includes(word);
    return {
      choice: same ? 'same_company' : 'not_stated',
      probabilities: { same_company: same ? 0.95 : 0.05 },
    } as never;
  },
};

describe('LinkedIn retrieval fixes', () => {
  it('keeps the scoped results when the plain search returned only a namesake', async () => {
    const found = await findLinkedInProfile({
      search: byShape(
        [prof('sarah-nurse', 'Sarah Jones - Nurse - NHS | LinkedIn')],
        [prof('sarah-fd', 'Sarah Jones - Finance Director - Northgate Group | LinkedIn')],
      ),
      decision: judge,
      name: 'Sarah Jones',
      company: 'Northgate Group',
    });
    expect(found.candidates.map((c) => c.url)).toContain('https://www.linkedin.com/in/sarah-fd');
    expect(found.likelyUrl).toBe('https://www.linkedin.com/in/sarah-fd');
  });

  it('scores more than five links, so the right one ranked sixth is found', async () => {
    const others = Array.from({ length: 6 }, (_, i) =>
      prof(`other-${i}`, `Sam Lee - Engineer - Firm ${i} | LinkedIn`),
    );
    const found = await findLinkedInProfile({
      search: byShape(
        [...others, prof('sam-right', 'Sam Lee - Director - Harbour Estates | LinkedIn')],
        [],
      ),
      decision: judge,
      name: 'Sam Lee',
      company: 'Harbour Estates',
    });
    expect(found.candidates).toHaveLength(5);
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/sam-right');
    expect(found.likelyUrl).toBe('https://www.linkedin.com/in/sam-right');
  });

  it('judges a tie across the whole pool, not only the five shown', async () => {
    const filler = Array.from({ length: 5 }, (_, i) =>
      prof(`f-${i}`, `Ann Park - Analyst - Other ${i} | LinkedIn`),
    );
    const found = await findLinkedInProfile({
      search: byShape(
        [
          prof('ann-1', 'Ann Park - Director - Solis Energy | LinkedIn'),
          ...filler,
          prof('ann-2', 'Ann Park - Head of Sales - Solis Energy | LinkedIn'),
        ],
        [],
      ),
      decision: judge,
      name: 'Ann Park',
      company: 'Solis Energy',
    });
    expect(found.likelyUrl).toBeNull();
  });

  it('merges snippets of one profile found by two queries', async () => {
    const found = await findLinkedInProfile({
      search: byShape(
        [prof('tb', 'Tom Bexley | LinkedIn', 'Professional profile.')],
        [prof('tb', 'Tom Bexley | LinkedIn', 'Director at Bexley & Sons.')],
      ),
      decision: judge,
      name: 'Tom Bexley',
      company: 'Bexley & Sons',
    });
    expect(found.candidates).toHaveLength(1);
    expect(found.candidates[0]!.snippet).toContain('Director at Bexley');
    expect(found.candidates[0]!.label).toBe('exact_match');
  });

  it('counts a current employer beside a past one, but never as Likely on its own', async () => {
    const found = await findLinkedInProfile({
      search: byShape(
        [
          prof(
            'mo',
            'Mo Ali - Director - Tidal Foods | LinkedIn',
            'Director at Tidal Foods. Formerly at Harbour Estates.',
          ),
        ],
        [],
      ),
      decision: judge,
      name: 'Mo Ali',
      company: 'Tidal Foods',
    });
    expect(found.candidates[0]!.label).toBe('exact_match');
    expect(found.likelyUrl).toBeNull();
  });

  it('still refuses a former employee when the judge says the company is not current', async () => {
    const notCurrent: DecisionClient = {
      yes: async () => null,
      pick: async () =>
        ({ choice: 'different_company', probabilities: { same_company: 0.05 } }) as never,
    };
    const found = await findLinkedInProfile({
      search: byShape(
        [
          prof(
            'tb',
            'Tom Bexley - Former Director - Bexley & Sons | LinkedIn',
            'Now a consultant.',
          ),
        ],
        [],
      ),
      decision: notCurrent,
      name: 'Tom Bexley',
      company: 'Bexley & Sons',
    });
    expect(found.candidates[0]!.label).toBe('namesake');
    expect(found.likelyUrl).toBeNull();
  });

  it('runs the looser searches when only namesakes with other names came back', async () => {
    const found = await findLinkedInProfile({
      search: byShape(
        [prof('x', 'Someone Else - CEO - Webvoxel | LinkedIn')],
        [],
        [prof('zaidh', 'Zaidh Zameer - Founder - Webvoxel | LinkedIn')],
      ),
      decision: judge,
      name: 'Zaid Zameer',
      company: 'Webvoxel',
    });
    expect(found.candidates.map((c) => c.url)).toContain('https://www.linkedin.com/in/zaidh');
  });

  it('reports the search unavailable only when both first searches fail', async () => {
    const down: SearchFn = async () => {
      throw new Error('down');
    };
    await expect(
      findLinkedInProfile({ search: down, decision: judge, name: 'Ann Park', company: 'Solis' }),
    ).rejects.toThrow('down');

    const half: SearchFn = async (q) => {
      if (q.startsWith('site:')) throw new Error('down');
      return [prof('ann', 'Ann Park - Director - Solis Energy | LinkedIn')];
    };
    const found = await findLinkedInProfile({
      search: half,
      decision: judge,
      name: 'Ann Park',
      company: 'Solis Energy',
    });
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/ann');
  });
});

describe('names in any script and compound surnames', () => {
  it('compares non-Latin names instead of erasing them', () => {
    expect(nameRelation('Мария Иванова', 'Мария Иванова')).toBe('same');
    expect(nameRelation('Мария Иванова', 'Ольга Иванова')).toBe('different');
    expect(nameRelation('张 伟', '张 伟')).toBe('same');
  });

  it('matches a compound surname written in full on one side only', () => {
    // At most "close": the shared token might be a middle name.
    expect(nameRelation('Maria Garcia Lopez', 'María García')).toBe('close');
    expect(nameRelation('Maria Garcia', 'María García López')).toBe('close');
    expect(nameRelation('John James Smith', 'John James')).toBe('close');
    expect(nameRelation('Maria Garcia', 'Maria Fernandez')).toBe('different');
  });
});

describe('review fixes, round 2', () => {
  it('never sends a non-Latin first name to the judge', async () => {
    const seen: string[] = [];
    const logJudge: DecisionClient = {
      yes: async ({ state }) => {
        seen.push(state);
        return null;
      },
      pick: async ({ state }) => {
        seen.push(state);
        return { choice: 'not_stated', probabilities: { same_company: 0.1 } } as never;
      },
    };
    await findLinkedInProfile({
      search: byShape(
        [prof('m', 'Мария Иванова | LinkedIn', 'Мария works in sales at Solis.')],
        [],
      ),
      decision: logJudge,
      name: 'Мария Иванова',
      company: 'Solis Energy',
      context: { niche: 'energy' },
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.join(' ')).not.toMatch(/Мария/i);
  });

  it('keeps names in scripts with vowel marks distinct', () => {
    expect(nameRelation('अमित शर्मा', 'अमीत शर्मा')).not.toBe('same');
    expect(nameRelation('अमित शर्मा', 'अमित शर्मा')).toBe('same');
  });

  it('never makes a middle-name overlap Likely', async () => {
    const found = await findLinkedInProfile({
      search: byShape([prof('jj', 'John James - Director - Harbour Estates | LinkedIn')], []),
      decision: judge,
      name: 'John James Smith',
      company: 'Harbour Estates',
    });
    expect(found.likelyUrl).toBeNull();
  });

  it('lets a name match from the looser searches into the pool past many unrelated results', async () => {
    const noise = Array.from({ length: 20 }, (_, i) =>
      prof(`n-${i}`, `Other Person ${i} - Analyst - Webvoxel | LinkedIn`),
    );
    const found = await findLinkedInProfile({
      search: byShape(noise.slice(0, 10), noise.slice(10), [
        prof('zaidh', 'Zaidh Zameer - Founder - Webvoxel | LinkedIn'),
      ]),
      decision: judge,
      name: 'Zaidh Zameer',
      company: 'Webvoxel',
    });
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/zaidh');
  });

  it('does not wait forever for a slow search, and then recommends nothing', async () => {
    const slow: SearchFn = async (q) =>
      q.startsWith('site:')
        ? new Promise<SearchResult[]>(() => undefined)
        : [prof('ann', 'Ann Park - Director - Solis Energy | LinkedIn')];
    const found = await findLinkedInProfile({
      search: slow,
      decision: judge,
      name: 'Ann Park',
      company: 'Solis Energy',
      waveMs: 50,
    });
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/ann');
    // The cut-off search may have held a second Ann Park at Solis: the rep decides.
    expect(found.likelyUrl).toBeNull();
  });

  it('keeps a tie a tie when the second match arrives late', async () => {
    const late: SearchFn = async (q) =>
      q.startsWith('site:')
        ? new Promise<SearchResult[]>((r) =>
            setTimeout(
              () => r([prof('ann-2', 'Ann Park - Head of Sales - Solis Energy | LinkedIn')]),
              200,
            ),
          )
        : [prof('ann-1', 'Ann Park - Director - Solis Energy | LinkedIn')];
    const found = await findLinkedInProfile({
      search: late,
      decision: judge,
      name: 'Ann Park',
      company: 'Solis Energy',
      waveMs: 50,
    });
    expect(found.likelyUrl).toBeNull();
  });

  it('reports unavailable when every first-wave search timed out', async () => {
    const hang: SearchFn = async () => new Promise<SearchResult[]>(() => undefined);
    await expect(
      findLinkedInProfile({
        search: hang,
        decision: judge,
        name: 'Ann Park',
        company: 'Solis',
        waveMs: 20,
      }),
    ).rejects.toThrow('search_unavailable');
  });

  it('keeps Cyrillic ё apart from е, and blanks a one-character CJK name', async () => {
    expect(nameRelation('Алёна Петрова', 'Алена Петрова')).not.toBe('same');
    expect(nameRelation('José Ruiz', 'Jose Ruiz')).toBe('same');
    expect(redactNames('Мария works at Solis', ['Мария Иванова'])).not.toMatch(/Мария/);
  });

  it('blanks a CJK name written without spaces', () => {
    expect(redactNames('王小明是Solis的总监', ['王 小明'])).not.toMatch(/王小明/);
    expect(redactNames('山田太郎はSolisの部長', ['山田 太郎'])).not.toMatch(/山田太郎/);
    expect(
      redactNames('王小明, CPA - Director at Solis', ['Xiaoming Wang', '王小明, CPA']),
    ).not.toMatch(/王小明/);
    expect(redactNames('김철수 works at Solis', ['김 철수'])).not.toMatch(/김철수/);
  });

  it('keeps a one-character surname inside the company name', () => {
    expect(redactNames('总监 at 王氏集团', ['王 小明'])).toContain('王氏集团');
    expect(redactNames('部長 at 太郎製作所', ['山田 太郎'])).toContain('太郎製作所');
    expect(redactNames('店長 at 𠮷野家', ['𠮷 太郎'])).toContain('𠮷野家');
    expect(redactNames('Director at Alpha Ltd', ['Al Smith'])).toContain('Alpha');
  });

  it('recommends nothing when a name match was cut from the pool (possible tie)', async () => {
    const roberts = Array.from({ length: 15 }, (_, i) =>
      prof(`rob-${i}`, `Robert Park - Analyst - Other ${i} | LinkedIn`),
    );
    const found = await findLinkedInProfile({
      search: byShape(
        [
          prof('rob-solis', 'Robert Park - Director - Solis Energy | LinkedIn'),
          ...roberts.slice(0, 9),
        ],
        [
          ...roberts.slice(9),
          prof('bob-solis', 'Bob Park - Head of Sales - Solis Energy | LinkedIn'),
        ],
      ),
      decision: judge,
      name: 'Robert Park',
      company: 'Solis Energy',
    });
    expect(found.likelyUrl).toBeNull();
  });

  it('recommends nothing when a loose search failed', async () => {
    const search: SearchFn = async (q) => {
      if (q.includes('LinkedIn') && !q.startsWith('site:')) return [];
      if (q.startsWith('site:') && q.includes('" "')) return [];
      if (q.toLowerCase().includes('"zameer"')) throw new Error('down');
      return [prof('zaidh', 'Zaidh Zameer - Founder - Webvoxel | LinkedIn')];
    };
    const found = await findLinkedInProfile({
      search,
      decision: judge,
      name: 'Zaidh Zameer',
      company: 'Webvoxel',
    });
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/zaidh');
    expect(found.likelyUrl).toBeNull();
  });

  it('puts exact-name profiles ahead of near ones in the pool', async () => {
    const near = Array.from({ length: 15 }, (_, i) =>
      prof(`near-${i}`, `Zaidh Zameer Khan ${i} - Analyst - Other | LinkedIn`),
    );
    const found = await findLinkedInProfile({
      search: byShape(near, [prof('exact', 'Zaidh Zameer - Founder - Webvoxel | LinkedIn')]),
      decision: judge,
      name: 'Zaidh Zameer',
      company: 'Webvoxel',
    });
    expect(found.candidates[0]!.url).toBe('https://www.linkedin.com/in/exact');
  });
});

describe('romanised names written either way round', () => {
  it('treats a reversed two-word romanisation as at most close', () => {
    expect(nameRelation('Wang Xiaoming', 'Xiaoming Wang')).toBe('close');
    expect(nameRelation('Wang Xiaoming', 'Wang Xiaoming')).toBe('same');
  });

  it('blanks every word of the romanisation, not just the first', () => {
    const text = 'Xiaoming is a director at Solis';
    expect(redactNames(text, ['王小明', 'Wang Xiaoming'])).toContain('Xiaoming');
    expect(redactNames(text, ['王小明', 'Wang Xiaoming'], ['Wang Xiaoming'])).not.toMatch(
      /Xiaoming/,
    );
  });

  it('keeps Xiaoming Wang from reaching Jev and still finds him', async () => {
    const queries: string[] = [];
    const seen: string[] = [];
    const lookup = await findLinkedInProfile({
      search: async (q) => {
        queries.push(q);
        return [
          {
            url: 'https://www.linkedin.com/in/xiaoming-wang',
            title: 'Xiaoming Wang - Director - Huawei | LinkedIn',
            snippet: 'Xiaoming leads sales at Huawei.',
          },
        ];
      },
      decision: {
        yes: async () => null,
        pick: async ({ state }) => {
          seen.push(state);
          return { choice: 'same_company', confidence: 0.9, probabilities: {} } as never;
        },
      },
      name: '王小明',
      altName: 'Wang Xiaoming',
      company: 'Huawei',
    });
    expect(lookup.candidates.length).toBeGreaterThan(0);
    expect(lookup.candidates[0]!.label).not.toBe('no_match');
    expect(seen.join(' ')).not.toMatch(/Xiaoming|Wang|王小明/);
    expect(
      queries.some((q) => q.startsWith('site:linkedin.com/in') && /Wang Xiaoming/.test(q)),
    ).toBe(true);
  });
});

describe('what Jev is sent: names and contact details are gone', () => {
  it('blanks every word of a comma-reversed candidate name', () => {
    expect(redactNames('Li, Wei is a director at Solis', ['Li, Wei'])).not.toMatch(/Li|Wei/);
    expect(redactNames('Whitlock Homes, run by Sarah', ['Sarah Whitlock, FRICS'])).toContain(
      'Whitlock Homes',
    );
  });

  it('blanks both parts of a Thai name written with a space', () => {
    const out = redactNames('คุณสมชายใจดี ผู้อำนวยการ บริษัท Solis', ['สมชาย ใจดี']);
    expect(out).not.toMatch(/สมชาย|ใจดี/);
    expect(out).toContain('Solis');
  });

  it('sends Jev neither the Thai name parts, a reversed name, nor a phone number in any digits', async () => {
    const sent: string[] = [];
    await findLinkedInProfile({
      search: async () => [
        {
          url: 'https://www.linkedin.com/in/li-wei',
          title: 'Wei Li - Director - Solis | LinkedIn',
          snippet: 'Li, Wei leads Solis. Call ٠١٢٣٤٥٦٧٨٩ or wei@münchen.example.',
        },
      ],
      // The real client, so what is captured is the text that would leave for the model.
      decision: createDecisionClient(
        async (body) => {
          sent.push(String(body.state));
          return { answers: { answer: { choice: 'same_company', confidence: 0.9 } } };
        },
        { model: 'm' },
      ),
      name: 'สมชาย ใจดี',
      altName: 'Li Wei',
      company: 'Solis',
    });
    expect(sent.length).toBeGreaterThan(0);
    const all = sent.join('\n');
    expect(all).toContain('Solis');
    expect(all).not.toMatch(/Wei|Li\b|สมชาย|ใจดี/);
    expect(all).not.toMatch(/0123456789|٠١٢٣٤٥٦٧٨٩|@/);
  });
});
