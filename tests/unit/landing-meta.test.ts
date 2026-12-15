import { describe, expect, it } from 'vitest';
import { formatEventDate, formatMetTime, greetingName } from '@/lib/landing/meta';
import { contactLinks, emailHref, phoneHref } from '@/lib/landing/contact-links';

describe('event date caption', () => {
  it('formats day and month name from the stored date', () => {
    expect(formatEventDate('2026-03-12')).toBe('12 Mar');
    expect(formatEventDate('2026-12-01T00:00:00Z')).toBe('1 Dec');
  });
  it('shows nothing for missing or odd values', () => {
    expect(formatEventDate(null)).toBeNull();
    expect(formatEventDate('')).toBeNull();
    expect(formatEventDate('soon')).toBeNull();
    expect(formatEventDate('2026-13-40')).toBeNull();
  });
});

describe('met-at time', () => {
  it('uses the rep’s time zone', () => {
    expect(formatMetTime('2026-06-10T13:05:00Z', 'Europe/London')).toBe('14:05');
    expect(formatMetTime('2026-06-10T13:05:00Z', 'America/New_York')).toBe('09:05');
  });
  it('falls back to UTC for a missing or invalid zone', () => {
    expect(formatMetTime('2026-06-10T13:05:00Z', null)).toBe('13:05');
    expect(formatMetTime('2026-06-10T13:05:00Z', 'Not/AZone')).toBe('13:05');
  });
  it('shows nothing without a real instant', () => {
    expect(formatMetTime(null, 'UTC')).toBeNull();
    expect(formatMetTime('nonsense', 'UTC')).toBeNull();
  });
});

describe('direct contact links', () => {
  it('validates phone and email', () => {
    expect(phoneHref('+44 7700 900123')).toBe('tel:+447700900123');
    expect(phoneHref('07700 900123')).toBe('tel:07700900123');
    expect(phoneHref('12')).toBeNull();
    expect(phoneHref('call me')).toBeNull();
    expect(emailHref('sam@buildrite.co.uk')).toBe('mailto:sam@buildrite.co.uk');
    expect(emailHref('sam@')).toBeNull();
    expect(emailHref('a b@c.co')).toBeNull();
  });
  it('only includes values that exist', () => {
    expect(contactLinks({})).toEqual([]);
    expect(contactLinks({ phone: ' ', contactEmail: null, linkedinUrl: 'javascript:1' })).toEqual(
      [],
    );
    expect(
      contactLinks({
        phone: '+447700900123',
        contactEmail: 'sam@x.co',
        linkedinUrl: 'https://www.linkedin.com/in/sam',
        website: 'buildrite.co.uk',
      }).map((l) => l.kind),
    ).toEqual(['call', 'email', 'linkedin', 'website']);
  });
});

describe('greeting name', () => {
  it('uses the first word as entered, without re-casing', () => {
    expect(greetingName('Tom Hargreaves')).toBe('Tom');
    expect(greetingName('  mcDonald  ')).toBe('mcDonald');
    expect(greetingName('Hargreaves, Tom')).toBe('Tom');
  });
  it('keeps a particle-led name whole and handles empty input', () => {
    expect(greetingName('van der Berg')).toBe('van der Berg');
    expect(greetingName('')).toBeNull();
    expect(greetingName(null)).toBeNull();
  });
});
