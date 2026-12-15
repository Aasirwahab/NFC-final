import { describe, expect, it } from 'vitest';
import {
  normaliseRequestContact,
  requestCountry,
  prospectRequestSchema,
  requestConsent,
  REQUEST_CONSENT_VERSION,
} from '@/lib/domain/prospect-requests';

describe('prospect request validation and consent', () => {
  const input = { kind: 'details', channel: 'email', contact: ' A@EXAMPLE.COM ', consent: true };
  it('requires explicit consent and accepts no prospect text beyond the contact value', () => {
    const schema = prospectRequestSchema();
    expect(schema.safeParse(input).success).toBe(true);
    expect(schema.safeParse({ ...input, consent: false }).success).toBe(false);
    expect(schema.safeParse({ ...input, consent: undefined }).success).toBe(false);
    expect(schema.safeParse({ ...input, note: 'Please call' }).success).toBe(false);
    expect(schema.safeParse({ ...input, bestTime: 'in ten minutes' }).success).toBe(false);
  });
  it('normalises the selected channel without changing the channel consented to', () => {
    expect(normaliseRequestContact('email', input.contact)).toBe('a@example.com');
    for (const channel of ['call', 'text', 'whatsapp'] as const) {
      expect(normaliseRequestContact(channel, '07700 900123', 'GB')).toBe('+447700900123');
      expect(normaliseRequestContact(channel, 'a@example.com')).toBeNull();
    }
    expect(normaliseRequestContact('email', '07700900123')).toBeNull();
  });
  it('preserves call normalization and the UK mobile check for messages', () => {
    expect(normaliseRequestContact('call', '020 7946 0958')).toBe('+442079460958');
    expect(normaliseRequestContact('call', '+1 (415) 555-0123')).toBe('+14155550123');
    expect(normaliseRequestContact('call', '0044 20 7946 0958')).toBe('+442079460958');
    expect(normaliseRequestContact('call', '+44 (0)20 7946 0958')).toBe('+442079460958');
    expect(normaliseRequestContact('call', '12345')).toBeNull();
    expect(normaliseRequestContact('text', '020 7946 0958', 'GB')).toBeNull();
  });

  it.each([
    ['GB', '07700 900123', '+447700900123'],
    ['US', '(415) 555-0123', '+14155550123'],
    ['AE', '050 123 4567', '+971501234567'],
    ['IN', '098765 43210', '+919876543210'],
    ['DE', '01512 3456789', '+4915123456789'],
    ['BR', '(11) 91234-5678', '+5511912345678'],
  ] as const)(
    'normalises national and international %s numbers for text and WhatsApp',
    (country, national, international) => {
      for (const channel of ['text', 'whatsapp'] as const) {
        expect(normaliseRequestContact(channel, national, country)).toBe(international);
        expect(normaliseRequestContact(channel, international)).toBe(international);
        expect(normaliseRequestContact(channel, international, 'GB')).toBe(international);
      }
    },
  );

  it('keeps UK international formatting and requires an international prefix without a hint', () => {
    expect(normaliseRequestContact('text', '0044 7700 900123')).toBe('+447700900123');
    expect(normaliseRequestContact('whatsapp', '+44 (0)7700 900123')).toBe('+447700900123');
    expect(normaliseRequestContact('text', '4155550123')).toBeNull();
  });

  it('uses a regional locale, with the rep’s London timezone as a UK fallback', () => {
    expect(requestCountry('en;q=1, de-DE;q=0.5, en-AE;q=0.9', 'UTC')).toBe('AE');
    expect(requestCountry('en-001, en-GB;q=0', 'Europe/London')).toBe('GB');
    expect(requestCountry('en, invalid_XX, *;q=0.1', 'UTC')).toBeUndefined();
  });

  it.each([
    '+441234567890',
    '+447600900123',
    '+1415555012',
    '+9715',
    '+491512345678901234',
    '+999123456789',
    '07700900123?body=x',
    '07700\n900123',
    'x'.repeat(255),
  ])('rejects invalid or hostile contact %j', (contact) => {
    expect(
      prospectRequestSchema('GB').safeParse({ ...input, channel: 'text', contact }).success,
    ).toBe(false);
  });
  it('pins the single-contact consent copy and its stored version', () => {
    expect(REQUEST_CONSENT_VERSION).toBe('2026-12-10-v2');
    expect(requestConsent('Sam', 'whatsapp')).toBe(
      'I agree Sam may message me on WhatsApp about this request.',
    );
    expect(requestConsent('Sam', 'linkedin')).toBe(
      'I agree Sam may message me on LinkedIn about this request.',
    );
    expect(requestConsent('Sam', 'call')).toBe('I agree Sam may call me about this request.');
  });

  it('accepts a LinkedIn request only as a canonical /in/ profile link', () => {
    const canonical = 'https://www.linkedin.com/in/tom-hargreaves';
    for (const pasted of [
      canonical,
      'linkedin.com/in/tom-hargreaves',
      ' http://uk.linkedin.com/in/tom-hargreaves/ ',
      'https://www.linkedin.com/in/tom-hargreaves?utm_source=share',
    ]) {
      expect(normaliseRequestContact('linkedin', pasted), pasted).toBe(canonical);
    }
    for (const bad of [
      'https://www.linkedin.com/company/acme',
      'https://www.linkedin.com/redir/redirect?url=https://evil.example',
      'https://linkedin.com.evil.example/in/tom',
      'https://example.com/in/tom',
      'javascript:alert(1)',
      'tom@example.com',
      '07700 900123',
      'https://www.linkedin.com/in/',
      `https://www.linkedin.com/in/${'a'.repeat(260)}`,
      'https://www.linkedin.com:8443/in/tom',
      'https://tom:pw@www.linkedin.com/in/tom',
      'https://www.linkedin.com/in/tom/details/experience',
    ]) {
      expect(normaliseRequestContact('linkedin', bad), bad).toBeNull();
    }
    expect(
      prospectRequestSchema('GB').safeParse({
        kind: 'details',
        channel: 'linkedin',
        contact: 'linkedin.com/in/tom-hargreaves',
        consent: true,
      }),
    ).toMatchObject({ success: true, data: { contact: canonical } });
  });
});
