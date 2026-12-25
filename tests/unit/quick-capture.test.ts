import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The small rules. Whose lead it is and what is saved: tests/integration/quick-capture.test.ts. */

const s = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  shared: [] as unknown[],
  broken: false,
}));

vi.mock('@/lib/api', () => ({}));
vi.mock('@/lib/landing/contact', () => ({}));
vi.mock('@/lib/landing/cookies', () => ({}));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from() {
      if (s.broken) throw new Error('down');
      const q = {
        select: () => q,
        eq: () => q,
        limit: async () => ({ data: s.shared, error: null }),
        maybeSingle: async () => ({ data: s.row, error: null }),
      };
      return q;
    },
  }),
}));

import { DEFAULT_CONTACT_FORM } from '@/lib/domain/contact-form';
import { carryOver } from '@/app/c/[code]/leave-details';
import { captureContact, hasContact } from '@/lib/landing/capture';
import { captureCopy, preferenceChannels } from '@/lib/landing/capture-view';

beforeEach(() => {
  Object.assign(s, { row: {}, shared: [], broken: false });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('small rules', () => {
  it('completes a national number with the visitor’s country, and never guesses one', () => {
    expect(captureContact('050 123 4567', 'AE')?.phone).toBe('+971501234567');
    expect(captureContact('07700 900123')?.phone).toBe('+447700900123');
    expect(captureContact('06 12 34 56 78')?.phone).toBe('0612345678');
    expect(captureContact('sarah@example.com')).toEqual({
      email: 'sarah@example.com',
      phone: null,
    });
  });
  it('promises to send the talk only when there was one', () => {
    expect(captureCopy('main', 'Alex', true).title).toBe(
      'Alex will send you what you talked about',
    );
    expect(captureCopy('main', 'Alex', false).title).toBe('Swap details with Alex');
    expect(captureCopy('swap', 'Alex', true).title).toBe('Swap details with Alex');
  });
  it('offers only channels that fit what they gave', () => {
    expect(preferenceChannels('phone', ['linkedin', 'whatsapp', 'call'])).toEqual([
      'whatsapp',
      'call',
    ]);
    // An email address does not say where someone is on LinkedIn.
    expect(preferenceChannels('email', ['linkedin', 'whatsapp', 'email'])).toEqual(['email']);
  });
  it('recognises a Phone Card submission by consent even without a retained address', async () => {
    s.row.prospect_consent_at = '2026-12-24';
    expect(await hasContact('s1')).toBe(true);
  });
  it('tells the page yes or no, never the contact', async () => {
    expect(await hasContact('s1')).toBe(false);
    s.shared = [{ id: 'l1' }];
    expect(await hasContact('s1')).toBe(true);
    s.shared = [];
    s.row.prospect_phone = '+447700900123';
    expect(await hasContact('s1')).toBe(true);
    s.broken = true;
    expect(await hasContact('s1')).toBe(false);
  });
});

it('carries everything typed into the fuller form, so nothing has to be typed twice', () => {
  const config = {
    ...DEFAULT_CONTACT_FORM,
    questions: [
      {
        id: 'q1',
        label: 'Best time to call?',
        type: 'text' as const,
        options: [],
        required: false,
      },
    ],
  };
  expect(
    carryOver(
      config,
      { contact: ' tom@example.com ', 'question:q1': 'Mornings', message: 'A quote, please' },
      'Alex',
    ),
  ).toEqual({
    kind: 'email',
    contact: 'tom@example.com',
    name: undefined,
    company: undefined,
    note: 'Best time to call? Mornings\nA quote, please',
  });
  expect(
    carryOver(config, { contact: '+44 7700 900123', message: 'm'.repeat(400) }, 'Alex'),
  ).toMatchObject({ kind: 'phone', note: 'm'.repeat(300) });
});
