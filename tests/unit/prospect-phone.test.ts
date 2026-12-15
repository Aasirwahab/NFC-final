import { describe, expect, it, vi } from 'vitest';
import { normalisePhone, normaliseProspectContact } from '@/lib/domain/prospect-answers';
import { normaliseCardLead } from '@/lib/domain/card-lead';

describe('normalisePhone', () => {
  it.each([
    ['07700 900123', '+447700900123'],
    ['020 7946 0958', '+442079460958'],
    ['020\u00a07946\u202f0958', '+442079460958'],
    ['+44 (0)20 7946-0958', '+442079460958'],
    ['00353 1 234 5678', '+35312345678'],
    ['+1 415 555 0123', '+14155550123'],
    ['4155550123', '4155550123'],
    // A French mobile typed without +33 is not UK-shaped, so it is not turned into +44.
    ['06 12 34 56 78', '0612345678'],
  ])('accepts %j as %j', (input, out) => {
    expect(normalisePhone(input)).toBe(out);
  });

  it.each(['12345', '1234567890123456', '07700 900 abc', '+44+7700900123', ''])(
    'rejects %j',
    (input) => {
      expect(normalisePhone(input)).toBeNull();
    },
  );

  it('still reads an email first', () => {
    expect(normaliseProspectContact('A@b.co')).toEqual({ email: 'a@b.co', phone: null });
    expect(normaliseProspectContact('07700\n900123')).toBeNull();
    expect(normaliseProspectContact('020 7946 0958')).toEqual({
      email: null,
      phone: '+442079460958',
    });
  });
});

it('can build a prospect WhatsApp link without loading Zod', async () => {
  vi.resetModules();
  vi.doMock('zod', () => {
    throw new Error('Zod must stay out of prospect contact links');
  });
  try {
    const { whatsappHref } = await import('@/lib/landing/contact-links');
    expect(whatsappHref('07700 900123')).toBe('https://wa.me/447700900123');
  } finally {
    vi.doUnmock('zod');
    vi.resetModules();
  }
});

describe('card lead phone', () => {
  it('keeps an international number the visitor shared', () => {
    const lead = normaliseCardLead({
      name: 'Ana',
      email: 'a@b.co',
      phone: '+34 612 345 678',
      consent: true,
    });
    expect(lead?.phone).toBe('+34612345678');
  });
});

import { looksLikeRequestContact } from '@/lib/domain/prospect-requests-view';

describe('browser check for a call request', () => {
  it('accepts landlines and international numbers for a call', () => {
    expect(looksLikeRequestContact('call', '020 7946 0958')).toBe(true);
    expect(looksLikeRequestContact('call', '+33 6 12 34 56 78')).toBe(true);
    expect(looksLikeRequestContact('call', '12345')).toBe(false);
  });
});
