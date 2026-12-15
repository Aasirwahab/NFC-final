import { describe, expect, it } from 'vitest';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';
import { formatEventDate } from '@/lib/landing/meta';

describe('contact links', () => {
  it('builds a plain mailto and refuses extra mail fields', () => {
    expect(emailHref('sam@example.com')).toBe('mailto:sam@example.com');
    expect(emailHref('sam@example.com?subject=Hi&body=x')).toBeNull();
    expect(emailHref('sam@example.com#x')).toBeNull();
    expect(emailHref('sam%0A@example.com')).toBeNull();
    expect(emailHref('')).toBeNull();
  });
  it('builds tel links from 7 to 15 digits only', () => {
    expect(phoneHref('+44 7700 900123')).toBe('tel:+447700900123');
    expect(phoneHref('12345')).toBeNull();
    expect(phoneHref('call me')).toBeNull();
  });
  it('rejects calendar dates that do not exist', () => {
    expect(formatEventDate('2026-12-08')).toBe('8 Dec');
    expect(formatEventDate('2026-02-31')).toBeNull();
  });
});
