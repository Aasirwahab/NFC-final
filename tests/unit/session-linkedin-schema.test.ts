import { describe, expect, it } from 'vitest';
import { sessionDetailsSchema } from '@/lib/schemas/sessions';

const parse = (linkedin_url: string) => sessionDetailsSchema.safeParse({ linkedin_url });

describe('linkedin_url must be a LinkedIn profile', () => {
  it('accepts profile links on any linkedin.com subdomain, typed with or without a scheme', () => {
    for (const ok of [
      'https://www.linkedin.com/in/jane-smith',
      'https://uk.linkedin.com/in/jane-smith/',
      'linkedin.com/in/jane-smith',
      'https://de.linkedin.com/in/jane-smith?trk=x',
    ]) {
      expect(parse(ok).success, ok).toBe(true);
    }
  });

  it('allows it to be empty', () => {
    const empty = parse('   ');
    expect(empty.success && empty.data.linkedin_url).toBeNull();
    expect(sessionDetailsSchema.safeParse({}).success).toBe(true);
  });

  it('refuses other sites, other LinkedIn pages and look-alike hosts', () => {
    for (const bad of [
      'https://example.com/in/jane-smith',
      'https://www.linkedin.com/company/acme',
      'https://www.linkedin.com/',
      'https://notlinkedin.com/in/jane',
      'https://linkedin.com.evil.example/in/jane',
      'http://www.linkedin.com/in/jane-smith',
    ]) {
      const r = parse(bad);
      expect(r.success, bad).toBe(false);
      expect(!r.success && r.error.issues[0]?.message).toContain('LinkedIn');
    }
  });

  it('refuses a link over 300 characters', () => {
    const long = `https://www.linkedin.com/in/${'a'.repeat(290)}`;
    expect(parse(long).success).toBe(false);
  });
});
