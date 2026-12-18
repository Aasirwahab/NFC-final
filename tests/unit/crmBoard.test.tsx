import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CrmTable,
  NO_COMPANY,
  groupByCompany,
  latestLabel,
  sortCrmLeads,
  type CrmLead,
} from '@/app/(app)/people/crm-table';
import type { PeopleNav } from '@/app/(app)/people/next-contact';

const EVENT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const nav: PeopleNav = { chip: 'hot' };

function lead(n: number, extra: Partial<CrmLead> = {}): CrmLead {
  return {
    id: id(n),
    eventId: EVENT,
    group: null,
    cardFree: false,
    attention: false,
    name: `Person ${n}`,
    company: null,
    subtitle: null,
    eventName: 'Expo A',
    meeting: null,
    initials: 'P',
    status: 'Waiting',
    age: '1d',
    searchText: `Person ${n}`,
    note: null,
    problems: [],
    customProblems: null,
    registeredAt: 1_000 * n,
    ...extra,
  };
}

const leads = [
  lead(1, { name: 'Cara', company: 'beta', lastActivity: 5_000 }),
  lead(2, { name: 'Abe', company: 'Acme' }),
  lead(3, { name: 'Bo', company: 'Beta' }),
  lead(4, { name: 'Dee' }),
];

describe('CRM table sorting and grouping', () => {
  it('sorts by latest activity newest first, falling back to capture time', () => {
    expect(sortCrmLeads(leads, { key: 'latest', dir: 'desc' }).map((l) => l.name)).toEqual([
      'Cara',
      'Dee',
      'Bo',
      'Abe',
    ]);
  });

  it('sorts text columns both ways and keeps blanks last', () => {
    const asc = sortCrmLeads(leads, { key: 'company', dir: 'asc' }).map((l) => l.name);
    const desc = sortCrmLeads(leads, { key: 'company', dir: 'desc' }).map((l) => l.name);
    expect(asc[0]).toBe('Abe');
    expect(asc.at(-1)).toBe('Dee');
    expect(desc.at(-1)).toBe('Dee');
    expect(sortCrmLeads(leads, { key: 'name', dir: 'asc' }).map((l) => l.name)).toEqual([
      'Abe',
      'Bo',
      'Cara',
      'Dee',
    ]);
  });

  it('uses the stage when present, else the status', () => {
    const staged = [
      lead(1, { name: 'X', stage: 'Proposal' }),
      lead(2, { name: 'Y', status: 'Hot' }),
    ];
    expect(sortCrmLeads(staged, { key: 'stage', dir: 'asc' }).map((l) => l.name)).toEqual([
      'Y',
      'X',
    ]);
  });

  it('groups companies case-insensitively, A–Z, with no company last', () => {
    const groups = groupByCompany(leads);
    expect(groups.map((g) => [g.company, g.leads.length])).toEqual([
      ['Acme', 1],
      ['beta', 2],
      [null, 1],
    ]);
  });

  it('labels latest activity relative to now, or the row age', () => {
    const now = 10 * 86_400_000;
    expect(latestLabel(lead(1, { lastActivity: now - 3 * 3_600_000 }), now)).toBe('3h');
    expect(latestLabel(lead(1, { lastActivity: now }), now)).toBe('just now');
    expect(latestLabel(lead(1, { age: '6d' }), now)).toBe('6d');
  });
});

describe('CrmTable render', () => {
  const html = renderToStaticMarkup(
    <CrmTable
      leads={[
        lead(1, {
          name: 'Cara',
          company: 'Beta',
          stage: 'Proposal',
          nextAction: 'Send pricing',
          channels: ['Email', 'LinkedIn'],
          note: 'SECRET private note',
          problems: ['HIDDEN problem'],
          customProblems: 'HIDDEN custom',
        }),
        lead(2, { name: 'Abe', company: 'Acme' }),
      ]}
      nav={nav}
    />,
  );

  it('links names with the list carried in the URL', () => {
    expect(html).toContain(`href="/sessions/${id(1)}/edit?from=people&amp;filter=hot"`);
  });

  it('shows stage, event, next action, channels and counts', () => {
    expect(html).toContain('Proposal');
    expect(html).toContain('Expo A');
    expect(html).toContain('Send pricing');
    expect(html).toContain('Email · LinkedIn');
    expect(html).toContain('2 people · 2 companies');
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain('aria-pressed="false"');
  });

  it('draws both the table and the mobile cards', () => {
    expect(html).toContain('<table');
    expect(html).toMatch(/<li[^>]*>/);
  });

  it('never shows private notes or problems', () => {
    expect(html).not.toContain('SECRET');
    expect(html).not.toContain('HIDDEN');
  });

  it('says so when the list is empty', () => {
    expect(renderToStaticMarkup(<CrmTable leads={[]} nav={nav} />)).toContain('Nobody here yet.');
    expect(NO_COMPANY).toBe('No company');
  });
});
