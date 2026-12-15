import { describe, expect, it } from 'vitest';
import { linkedinHref, linkedinProfileHref } from '@/lib/domain/linkedin';

describe('linkedinHref — only a real LinkedIn profile becomes a button', () => {
  it('accepts only https linkedin.com/in/<slug>', () => {
    expect(linkedinHref('https://www.linkedin.com/in/zaid')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
    // One written form: www host, no trailing slash, no query or fragment.
    expect(linkedinHref(' https://linkedin.com/in/zaid/ ')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
    expect(linkedinHref('https://www.linkedin.com/in/zaid?trk=x#top')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
    expect(linkedinHref('https://www.linkedin.com:443/in/zaid')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
  });

  it('refuses anything else', () => {
    for (const url of [
      null,
      '',
      'linkedin.com/in/zaid',
      'http://www.linkedin.com/in/zaid',
      'https://uk.linkedin.com/in/zaid',
      'https://linkedin.com.evil.example/in/zaid',
      'https://evil-linkedin.com/in/zaid',
      'https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fevil.example',
      'https://www.linkedin.com/company/acme',
      'https://www.linkedin.com/feed/',
      'https://www.linkedin.com/in/',
      'https://www.linkedin.com/in/zaid/details/experience',
      'https://user:pw@www.linkedin.com/in/zaid',
      'https://www.linkedin.com:8443/in/zaid',
      `https://www.linkedin.com/in/${'a'.repeat(101)}`,
      'javascript:alert(1)',
    ]) {
      expect(linkedinHref(url), String(url)).toBeNull();
    }
  });
});

describe('linkedinProfileHref — a prospect’s profile keeps country subdomains', () => {
  it('accepts /in/ profiles on any linkedin.com subdomain', () => {
    expect(linkedinProfileHref(' https://uk.linkedin.com/in/zaid ')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
  });
  it('is the same parser: one segment, no port, no credentials', () => {
    for (const url of [
      'https://www.linkedin.com/in/zaid/details/experience',
      'https://uk.linkedin.com:8443/in/zaid',
      'https://user@uk.linkedin.com/in/zaid',
    ])
      expect(linkedinProfileHref(url), url).toBeNull();
    expect(linkedinProfileHref('https://uk.linkedin.com/in/zaid/?trk=x')).toBe(
      'https://www.linkedin.com/in/zaid',
    );
  });
  it('still refuses redirects, company pages and look-alikes', () => {
    for (const url of [
      'https://www.linkedin.com/redir/redirect?url=x',
      'https://www.linkedin.com/company/acme',
      'http://www.linkedin.com/in/zaid',
      'https://evil-linkedin.com/in/zaid',
    ])
      expect(linkedinProfileHref(url), url).toBeNull();
  });
});
