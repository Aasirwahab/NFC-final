import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ on: true, row: null as unknown }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => m.on }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.row, error: null }) }) }),
    }),
  }),
}));
const { linkedinDoubted } = await import('@/lib/enrich/person/store');

const url = 'https://www.linkedin.com/in/fictional-sam';
const lead = { id: 's', linkedin_url: url, prospect_name: 'Sam Lee' };
const done = { url, status: 'done', profile_name: 'Sam Lee' };

it.each([
  ['no lookup yet', null, lead, false],
  ['still running', { ...done, status: 'pending', profile_name: null }, lead, false],
  ['the same name', done, lead, false],
  ['another name', { ...done, profile_name: 'Priya Raman' }, lead, true],
  ['no name typed', done, { ...lead, prospect_name: null }, false],
  [
    'a lookup of an older link',
    { ...done, url: `${url}-old`, profile_name: 'Priya Raman' },
    lead,
    false,
  ],
])('%s', async (_, row, session, doubted) => {
  m.on = true;
  m.row = row;
  expect(await linkedinDoubted(session)).toBe(doubted);
});

it('needs no paid lookup', async () => {
  m.on = false;
  m.row = { ...done, profile_name: 'Priya Raman' };
  expect(await linkedinDoubted(lead)).toBe(false);
});
