import { expect, it, vi } from 'vitest';
import { needsContact, recoveryAction, startRecoverySearch } from '@/lib/rep/recovery';
import { phoneDrafts } from '@/app/(app)/dashboard/phone-drafts';

const blank = {
  prospect_name: null,
  prospect_company: null,
  memorable_info: null,
  problems: [],
  custom_problems: null,
  linkedin_url: null,
  prospect_email: null,
  prospect_phone: null,
  prospect_submitted_email: null,
  prospect_submitted_phone: null,
  bookings: [],
};
const lead = { ...blank, prospect_name: 'Ari Fiction' };

it('includes partial captures with any identity or note, and skips blanks', () => {
  expect(needsContact(lead)).toBe(true);
  expect(needsContact({ ...blank, prospect_company: 'Fictional Co' })).toBe(true);
  expect(needsContact({ ...blank, memorable_info: 'Fictional note' })).toBe(true);
  expect(needsContact({ ...blank, custom_problems: 'Fictional topic' })).toBe(true);
  expect(needsContact({ ...blank, problems: ['Fictional problem'] })).toBe(true);
  expect(needsContact({ ...blank, prospect_name: '   ' })).toBe(false);
});

it.each([
  { linkedin_url: 'https://www.linkedin.com/in/fictional' },
  { prospect_email: 'fiction@example.test' },
  { prospect_phone: '+44 7700 900123' },
  { prospect_submitted_email: 'fiction@example.test' },
  { prospect_submitted_phone: '+44 7700 900123' },
  { status: 'voided' },
  { erasure_requested_at: '2026-12-08' },
  { followup_outcome: 'dropped' },
  { bookings: [{ status: 'confirmed' }] },
  { bookings: [{ status: 'rescheduled' }] },
])('excludes a lead with a contact channel or closed state %#', (excluded) => {
  expect(needsContact({ ...lead, ...excluded })).toBe(false);
});

it('keeps cancelled bookings and treats whitespace as empty', () => {
  expect(needsContact({ ...lead, prospect_phone: '  ', bookings: [{ status: 'cancelled' }] })).toBe(
    true,
  );
});

it('uses the existing LinkedIn name rules, including names written without spaces', () => {
  expect(recoveryAction('王小明', null).label).toBe('Search LinkedIn');
  expect(recoveryAction('Ari Fiction', null).label).toBe('Search LinkedIn');
  expect(recoveryAction('Ari', 'Fictional Co').label).toBe('Search LinkedIn');
  expect(recoveryAction('Ari', null).label).toBe('Add their company');
  expect(recoveryAction(null, 'Fictional Co').label).toBe('Add phone or email');
});

it('runs the arrival search once across refresh and Back, even if the first effect is cleaned up', () => {
  vi.useFakeTimers();
  let url = new URL('https://example.test/sessions/lead/edit?tab=details&recovery=linkedin');
  vi.stubGlobal('window', {
    location: {
      get href() {
        return url.href;
      },
    },
    history: {
      replaceState: (_state: unknown, _title: string, next: string) => {
        url = new URL(next, url);
      },
    },
  });
  const search = vi.fn();
  try {
    startRecoverySearch(search)(); // React may clean up and restart the effect before it runs.
    startRecoverySearch(search);
    expect(search).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(search).toHaveBeenCalledTimes(1);
    expect(url.searchParams.get('tab')).toBe('details');
    const consumed = url.href;
    for (const href of [
      consumed,
      'https://example.test/sessions/lead/edit?tab=details',
      consumed,
    ]) {
      url = new URL(href);
      startRecoverySearch(search);
      vi.runAllTimers();
    }
    expect(search).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('reads only the signed-in rep’s draft keys and returns names without private notes', () => {
  const now = Date.parse('2026-12-08T19:00:00Z');
  const stored = new Map([
    [
      'insignar:draft:own',
      JSON.stringify({ savedAt: now, fields: { name: 'Ari Fiction', memorable: 'Private memo' } }),
    ],
    ['insignar:draft:another-account', JSON.stringify({ savedAt: now, name: 'Other Fiction' })],
    [
      'insignar:draft:expired',
      JSON.stringify({ savedAt: now - 86_400_000, name: 'Expired Fiction' }),
    ],
    ['insignar:draft:bad', 'null'],
  ]);
  const read = vi.fn((key: string) => stored.get(key) ?? null);
  expect(
    phoneDrafts(
      [
        { id: 'own', name: null },
        { id: 'expired', name: null },
        { id: 'bad', name: null },
      ],
      read,
      now,
    ),
  ).toEqual([{ id: 'own', name: 'Ari Fiction' }]);
  expect(read.mock.calls.flat()).toEqual([
    'insignar:draft:own',
    'insignar:draft:expired',
    'insignar:draft:bad',
  ]);
});
