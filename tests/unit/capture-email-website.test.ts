import { describe, expect, it } from 'vitest';
import { cleanWebsite, isPlausibleEmail, NO_CARD, cleanCard } from '@/lib/capture/card-fields';
import { domainFromEmail, domainFromWebsite } from '@/lib/enrich/domain';
import { sessionDetailsSchema } from '@/lib/schemas/sessions';

describe('Unicode emails round-trip from card to save', () => {
  it('saves an address the card reader accepted', () => {
    const card = cleanCard({
      name: null,
      name_latin: null,
      title: null,
      company: null,
      email: 'Müller@Bücher.de',
      phone: null,
      website: null,
    });
    expect(card.email).toBe('müller@bücher.de');
    const saved = sessionDetailsSchema.safeParse({ prospect_email: card.email });
    expect(saved.success && saved.data.prospect_email).toBe('müller@bücher.de');
  });

  it('still saves ordinary addresses and refuses broken or over-long ones', () => {
    expect(sessionDetailsSchema.safeParse({ prospect_email: 'sarah@whitlock.co.uk' }).success).toBe(
      true,
    );
    expect(sessionDetailsSchema.safeParse({ prospect_email: 'nope' }).success).toBe(false);
    expect(
      sessionDetailsSchema.safeParse({ prospect_email: `${'a'.repeat(250)}@b.com` }).success,
    ).toBe(false);
  });

  it('allows an xn-- ending', () => {
    expect(isPlausibleEmail('a@example.xn--p1ai')).toBe(true);
    expect(isPlausibleEmail('a@example.c')).toBe(false);
  });

  it('keeps the employer domain of an international address, as punycode', () => {
    expect(domainFromEmail('müller@bücher.de')).toBe('xn--bcher-kva.de');
    expect(domainFromEmail('sarah@gmail.com')).toBeNull();
    expect(domainFromEmail('sarah@whitlock.co.uk')).toBe('whitlock.co.uk');
  });
});

describe('websites that are not a company site', () => {
  it('rejects lnkd.in and IP addresses on the card and in the pipeline', () => {
    expect(cleanWebsite('lnkd.in/abc')).toBeNull();
    expect(cleanWebsite('192.168.0.1')).toBeNull();
    expect(cleanWebsite('acme.co.uk')).toBe('acme.co.uk');
    expect(domainFromWebsite('https://lnkd.in/abc')).toBeNull();
    expect(domainFromWebsite('10.0.0.1')).toBeNull();
    expect(domainFromWebsite('acme.co.uk')).toBe('acme.co.uk');
    expect(domainFromEmail('x@10.0.0.1')).toBeNull();
  });

  it('keeps NO_CARD empty', () => {
    expect(NO_CARD.website).toBeNull();
  });
});
