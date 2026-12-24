import { describe, expect, it } from 'vitest';
import { hasConversation } from '@/lib/domain/pitch';

describe('capture drafts', () => {
  const draft = {
    name: 'Sarah Whitlock',
    company: 'Whitlock Homes',
    website: '',
    email: '',
    phone: '',
    linkedin: '',
    niche: 'Property developers',
    problems: ['Deals stall waiting on funding'],
    customProblems: '',
    memorable: '',
  };

  const empty = { ...draft, name: '', company: '', niche: '', problems: [] };

  it('keeps the changed form fields, with their starting values, across JSON storage', () => {
    const before = Date.now();
    const stored = JSON.parse(serializeCaptureDraft(draft, empty));

    expect(stored.fields).toEqual({
      name: draft.name,
      company: draft.company,
      niche: draft.niche,
      problems: draft.problems,
    });
    expect(stored.base).toEqual({ name: '', company: '', niche: '', problems: [] });
    expect(stored.savedAt).toBeGreaterThanOrEqual(before);
    expect(stored.savedAt).toBeLessThanOrEqual(Date.now());
  });

  it('restores a draft that can make a pitch from the conversation alone', () => {
    const conversation = { ...empty, customProblems: 'They raised delivery delays' };
    const stored = JSON.parse(serializeCaptureDraft(conversation, empty));
    const restored = restorableDraft(stored, empty, Date.now());
    expect(restored).toEqual(conversation);
    expect(
      hasConversation({ problems: restored!.problems, custom_problems: restored!.customProblems }),
    ).toBe(true);
  });

  it('keeps the private note on the phone, and nothing outside the known fields', () => {
    const text = serializeCaptureDraft(
      { ...draft, memorable: 'Met at the bar', memorable_info: 'x' } as typeof draft,
      empty,
    );
    expect(JSON.parse(text).fields.memorable).toBe('Met at the bar');
    expect(text).not.toContain('memorable_info');
  });

  it('brings a private note back after a reload', () => {
    const stored = JSON.parse(
      serializeCaptureDraft({ ...empty, memorable: 'Dog called Max' }, empty),
    );
    expect(restorableDraft(stored, empty, Date.now())?.memorable).toBe('Dog called Max');
  });
});

import { chipProblemsForAll, joinNiches, parseNicheList } from '@/lib/capture/chips';

describe('several areas at once', () => {
  const niches = [
    { name: 'Clinics', problems: ['Missed calls', 'No-shows'] },
    { name: 'Trades', problems: ['Missed calls', 'Slow quotes'] },
  ];

  it('shows each problem once across every ticked area', () => {
    expect(chipProblemsForAll(niches, ['Clinics', 'Trades'], [])).toEqual([
      'Missed calls',
      'No-shows',
      'Slow quotes',
    ]);
  });

  it('round-trips the ticked areas through the single niche column', () => {
    const stored = joinNiches(['Clinics', 'Trades']);
    expect(parseNicheList(stored, niches)).toEqual(['Clinics', 'Trades']);
  });

  it('starts on the first area, and drops an area that no longer exists', () => {
    expect(parseNicheList(null, niches)).toEqual(['Clinics']);
    expect(parseNicheList('Gone | Trades', niches)).toEqual(['Trades']);
  });

  it('falls back to the playbook when nothing is ticked and the event has no problems', () => {
    expect(chipProblemsForAll([{ name: 'A', problems: [] }], [], ['Common one'])).toEqual([
      'Common one',
    ]);
  });
});

import { visibleChips } from '@/lib/capture/chips';

describe('long chip lists', () => {
  const all = Array.from({ length: 20 }, (_, i) => `p${i}`);

  it('shows eight, hides the rest, and says how many', () => {
    const v = visibleChips(all, [], false);
    expect(v.shown).toHaveLength(8);
    expect(v.hiddenCount).toBe(12);
  });

  it('keeps a ticked chip on screen even when it is deep in the list', () => {
    const v = visibleChips(all, ['p19'], false);
    expect(v.shown.slice(0, 8)).toEqual(all.slice(0, 8));
    expect(v.shown).toContain('p19');
    expect(v.hiddenCount).toBe(11);
  });

  it('shows everything when expanded', () => {
    expect(visibleChips(all, ['p3'], true)).toEqual({ shown: all, hiddenCount: 0 });
  });
});

describe('niche storage limit', () => {
  it('keeps whole area names only when the joined text would pass 80 characters', () => {
    const long = ['a'.repeat(40), 'b'.repeat(30), 'c'.repeat(20)];
    expect(joinNiches(long)).toBe(`${'a'.repeat(40)} | ${'b'.repeat(30)}`);
  });
});

it('offers plant hire problems without maritime suggestions', () => {
  const niches = [
    {
      name: 'Maritime',
      problems: [
        'IMO reporting deadlines',
        'Port state control prep',
        'Crew certification tracking',
      ],
    },
    { name: 'Plant hire', problems: ['Machine availability'] },
  ];
  expect(chipProblemsForAll(niches, ['Plant hire'], [])).toEqual(['Machine availability']);
  expect(chipProblemsForAll(niches, ['Maritime', 'Plant hire'], [])).toHaveLength(4);
});

import {
  draftAction,
  draftExpired,
  draftValues,
  restorableDraft,
  sameDraft,
  serializeCaptureDraft,
  type CaptureDraft,
} from '@/lib/capture/draft';

describe('drafts follow unsaved changes', () => {
  const base: CaptureDraft = {
    name: 'Sarah',
    company: 'Whitlock',
    website: '',
    email: '',
    phone: '',
    linkedin: '',
    niche: 'Property',
    problems: ['A'],
    customProblems: 'old note',
    memorable: '',
  };
  const now = Date.parse('2026-12-04T12:00:00Z');
  const edit = (over: Partial<CaptureDraft>, at = now - 1000) => ({
    ...JSON.parse(serializeCaptureDraft({ ...base, ...over }, base)),
    savedAt: at,
  });

  it('keeps only the changed fields, each with the value it started from', () => {
    const d = JSON.parse(serializeCaptureDraft({ ...base, phone: '0770' }, base));
    expect(d.fields).toEqual({ phone: '0770' });
    expect(d.base).toEqual({ phone: '' });
  });

  it('restores the edits when nothing on the server changed', () => {
    expect(restorableDraft(edit({ phone: '0770' }), base, now)?.phone).toBe('0770');
  });

  it('does not care whether the phone clock is ahead or behind the server', () => {
    // Ahead: stamped in the future. Behind: stamped hours ago but inside the 12 hours.
    expect(restorableDraft(edit({ phone: '0770' }, now + 3 * 3600_000), base, now)?.phone).toBe(
      '0770',
    );
    expect(restorableDraft(edit({ phone: '0770' }, now - 11 * 3600_000), base, now)?.phone).toBe(
      '0770',
    );
  });

  it('still restores after a write that touched no details (the form values are unchanged)', () => {
    // A page rewrite, enrichment or a first view leave the fields as they were: same baseline.
    expect(restorableDraft(edit({ email: 'a@b.co' }), { ...base }, now)?.email).toBe('a@b.co');
  });

  it('lets a real server change to the same field win, and still restores the other fields', () => {
    const d = edit({ phone: '0770', email: 'a@b.co' });
    const r = restorableDraft(d, { ...base, phone: '0161 999' }, now);
    expect(r?.phone).toBe('0161 999');
    expect(r?.email).toBe('a@b.co');
    expect(
      restorableDraft(edit({ phone: '0770' }), { ...base, phone: '0161 999' }, now),
    ).toBeNull();
  });

  it('gives nothing back for a draft equal to the form, or older than 12 hours', () => {
    expect(restorableDraft(edit({}), base, now)).toBeNull();
    expect(restorableDraft(edit({ phone: '1' }, now - 13 * 3600_000), base, now)).toBeNull();
    expect(draftExpired({ savedAt: now - 13 * 3600_000 }, now)).toBe(true);
    expect(draftExpired({}, now)).toBe(true);
  });

  it('keeps a note the rep cleared to nothing', () => {
    expect(restorableDraft(edit({ customProblems: '' }), base, now)?.customProblems).toBe('');
    expect(draftValues({ customProblems: '' }, base).customProblems).toBe('');
  });

  it('still reads an older flat draft', () => {
    const old = { savedAt: now - 1000, ...base, phone: '0770', line: 'quick' };
    const r = restorableDraft(old, base, now);
    expect(r?.phone).toBe('0770');
    expect(r?.customProblems).toBe('old note\nquick');
  });

  it("folds an older draft's separate quick note into the note", () => {
    expect(draftValues({ line: 'said hi' }, { ...base, customProblems: '' }).customProblems).toBe(
      'said hi',
    );
    expect(draftValues({ name: 5 }, base).name).toBe('Sarah');
  });

  it('compares drafts by value', () => {
    expect(sameDraft(base, { ...base, problems: ['A'] })).toBe(true);
    expect(sameDraft(base, { ...base, problems: ['B'] })).toBe(false);
  });

  it('writes after any unsaved change, clears when back to saved values, skips right after a save', () => {
    expect(draftAction({ saved: false, dirty: true })).toBe('write');
    expect(draftAction({ saved: false, dirty: false })).toBe('clear');
    expect(draftAction({ saved: true, dirty: false })).toBe('skip');
  });
});

it('puts personal topics first, deduplicates by name and fits six chips', () => {
  expect(
    chipProblemsForAll(
      [{ name: 'Expo', problems: ['HIRING', 'Quotes', 'Stock', 'Risk', 'Planning', 'Training'] }],
      ['Expo'],
      ['Hiring', 'Invoices'],
    ),
  ).toEqual(['Hiring', 'Invoices', 'Quotes', 'Stock', 'Risk', 'Planning']);
});
