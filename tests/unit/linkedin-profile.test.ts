import { describe, expect, it, vi } from 'vitest';
import {
  lookupLinkedInProfile,
  parseProfileTitle,
  profileFromResult,
  profileSlug,
} from '@/lib/lookup/linkedin-profile';

const hit = (url: string, title: string) => ({ url, title, snippet: '' });

describe('parseProfileTitle', () => {
  it('reads "Name - Title at Company - LinkedIn"', () => {
    expect(
      parseProfileTitle('Ali Hassan - Chief Financial Officer at Inntelo AI - LinkedIn'),
    ).toEqual({
      name: 'Ali Hassan',
      headline: 'Chief Financial Officer at Inntelo AI',
      title: 'Chief Financial Officer',
      company: 'Inntelo AI',
    });
  });

  it('reads "Name - Company | LinkedIn"', () => {
    expect(parseProfileTitle('Guillaume Faury - Airbus | LinkedIn')).toEqual({
      name: 'Guillaume Faury',
      headline: 'Airbus',
      title: null,
      company: 'Airbus',
    });
  });

  it('reads "Name - Title - Company | LinkedIn"', () => {
    expect(
      parseProfileTitle('Sarah Jones - Head of Sales - Bluewave Logistics | LinkedIn'),
    ).toEqual({
      name: 'Sarah Jones',
      headline: 'Head of Sales - Bluewave Logistics',
      title: 'Head of Sales',
      company: 'Bluewave Logistics',
    });
  });

  it('reads a title with no company', () => {
    expect(parseProfileTitle('Priya Nair - Founder | LinkedIn')).toMatchObject({
      name: 'Priya Nair',
      title: 'Founder',
      company: null,
    });
  });

  it('reads a name alone', () => {
    expect(parseProfileTitle('Tom Baker | LinkedIn')).toEqual({
      name: 'Tom Baker',
      headline: null,
      title: null,
      company: null,
    });
  });

  it('accepts both the "| LinkedIn" and "- LinkedIn" endings, and en dashes', () => {
    expect(parseProfileTitle('Tom Baker – CEO at Acme – LinkedIn')).toMatchObject({
      title: 'CEO',
      company: 'Acme',
    });
    expect(parseProfileTitle('Tom Baker - CEO at Acme | LinkedIn')).toMatchObject({
      title: 'CEO',
      company: 'Acme',
    });
  });

  it('drops credentials after a comma from the name', () => {
    expect(
      parseProfileTitle('Sarah Jones, CPA - Controller at Fenwick Ltd | LinkedIn'),
    ).toMatchObject({ name: 'Sarah Jones', title: 'Controller', company: 'Fenwick Ltd' });
  });

  it('drops the Korean honorific', () => {
    expect(parseProfileTitle('김철수님 - 삼성전자 | LinkedIn')).toMatchObject({
      name: '김철수',
      company: null, // unspaced non-Latin text could be a job title: never guessed
    });
    expect(parseProfileTitle('김철수 님 - 삼성전자 - LinkedIn')?.name).toBe('김철수');
  });

  it('keeps a non-Latin name and company', () => {
    expect(parseProfileTitle('王小明 - 华为技术有限公司 | LinkedIn')).toMatchObject({
      name: '王小明',
      company: '华为技术有限公司',
    });
  });

  it('never uses a company cut off by "..."', () => {
    expect(parseProfileTitle('Ali Hassan - Chief Financial Officer at Inntelo...')).toMatchObject({
      name: 'Ali Hassan',
      title: 'Chief Financial Officer',
      company: null,
    });
    expect(parseProfileTitle('Sarah Jones - Head of Sales - Bluewave Logis...')).toMatchObject({
      title: 'Head of Sales',
      company: null,
    });
    expect(parseProfileTitle('Guillaume Faury - Airb…')).toMatchObject({ company: null });
  });

  it('returns nothing when the name itself was cut off', () => {
    expect(parseProfileTitle('Guillaume Fau...')).toBeNull();
  });

  it('does not guess a company from a long or odd headline', () => {
    expect(
      parseProfileTitle('Ali Hassan - CFO - Finance - Growth - Speaker | LinkedIn'),
    ).toMatchObject({ title: 'CFO', company: null });
    expect(parseProfileTitle('Ali Hassan - Helping teams grow - Coach | LinkedIn')).toMatchObject({
      title: null,
      company: null,
    });
  });

  it('does not take "Self-employed" or "Freelance" for a company', () => {
    expect(parseProfileTitle('Ali Hassan - Self-employed | LinkedIn')?.company).toBeNull();
    expect(
      parseProfileTitle('Ali Hassan - Consultant at Freelance | LinkedIn')?.company,
    ).toBeNull();
  });

  it('rejects titles that are not a person', () => {
    expect(parseProfileTitle('LinkedIn')).toBeNull();
    expect(parseProfileTitle('')).toBeNull();
    expect(parseProfileTitle('Sign Up | LinkedIn')).toBeNull();
    expect(parseProfileTitle('LinkedIn Member | LinkedIn')).toBeNull();
    expect(parseProfileTitle('Page Not Found | LinkedIn')).toBeNull();
    expect(parseProfileTitle('12345 | LinkedIn')).toBeNull();
  });
});

describe('never guessing the company', () => {
  const company = (t: string) => parseProfileTitle(t)?.company ?? null;

  it('gives no company when "..." comes before or after the LinkedIn ending', () => {
    expect(company('Ali Hassan - CFO at Inntelo... | LinkedIn')).toBeNull();
    expect(company('Ali Hassan - CFO at Inntelo | LinkedIn...')).toBeNull();
    expect(company('Ali Hassan - CFO at Inntelo… - LinkedIn')).toBeNull();
    expect(company('Ali Hassan - Airbus Hel... | LinkedIn')).toBeNull();
  });

  it('refuses single parts that are not a company', () => {
    for (const part of [
      'Open to work',
      'Looking for new opportunities',
      'Student',
      'Software Engineering',
      'Business Development',
      'Sales',
      'Greater London Area',
      'London, United Kingdom',
      'Former CFO',
      'Retired',
      'Helping founders grow their business faster',
      'Direktor Vertrieb',
      'directeur commercial',
      '首席财务官',
      '재무 이사',
    ]) {
      expect(company(`Ali Hassan - ${part} | LinkedIn`), part).toBeNull();
    }
  });

  it('does not take a past role as title or company', () => {
    expect(parseProfileTitle('Ali Hassan - Former CFO at Acme | LinkedIn')).toMatchObject({
      title: null,
      company: null,
    });
    expect(company('Ali Hassan - Ex-Google | LinkedIn')).toBeNull();
    expect(company('Ali Hassan - CFO at Previously Acme | LinkedIn')).toBeNull();
  });

  it('refuses a place or status as the company in "Title at X"', () => {
    expect(company('Ali Hassan - CFO at London, United Kingdom | LinkedIn')).toBeNull();
    expect(company('Ali Hassan - Consultant at Open to work | LinkedIn')).toBeNull();
  });

  it('still takes clear shapes', () => {
    expect(company('Ali Hassan - Bank of America | LinkedIn')).toBe('Bank of America');
    expect(company('王小明 - 华为技术有限公司 | LinkedIn')).toBe('华为技术有限公司');
    expect(company('Ali Hassan - Director - Acme Ltd | LinkedIn')).toBe('Acme Ltd');
  });
});

describe('profileSlug', () => {
  it('canonicalises profile links and rejects everything else', () => {
    expect(profileSlug('https://uk.linkedin.com/in/Ali-Hassan-1A2B?trk=x')).toBe('ali-hassan-1a2b');
    expect(profileSlug('https://www.linkedin.com/company/acme')).toBeNull();
    expect(profileSlug('https://example.com/in/ali')).toBeNull();
    expect(profileSlug('nonsense')).toBeNull();
    expect(profileSlug('javascript://www.linkedin.com/in/x')).toBeNull();
    expect(profileSlug('ftp://www.linkedin.com/in/x')).toBeNull();
  });
});

describe('profileFromResult', () => {
  const results = [
    hit('https://www.linkedin.com/in/ali-hassan-other', 'Ali Hassan - Plumber - LinkedIn'),
    hit('https://www.linkedin.com/company/inntelo', 'Inntelo AI | LinkedIn'),
    hit(
      'https://uk.linkedin.com/in/ali-hassan-1a2b',
      'Ali Hassan - Chief Financial Officer at Inntelo AI - LinkedIn',
    ),
  ];

  it('picks the result at exactly that profile, not a namesake', () => {
    expect(profileFromResult('ali-hassan-1a2b', results)).toMatchObject({
      company: 'Inntelo AI',
    });
  });

  it('returns null when no result is that profile', () => {
    expect(profileFromResult('someone-else', results)).toBeNull();
    expect(profileFromResult('', results)).toBeNull();
    expect(profileFromResult('ali-hassan-1a2b', [])).toBeNull();
  });

  it('skips an account wall even when its URL matches the scanned profile', () => {
    const url = 'https://www.linkedin.com/in/ali-hassan-1a2b';
    const accountWall = hit(url, 'Sign In | LinkedIn');
    expect(profileFromResult('ali-hassan-1a2b', [accountWall])).toBeNull();
    expect(
      profileFromResult('ali-hassan-1a2b', [
        accountWall,
        hit(url, 'Ali Hassan - CFO at Inntelo AI | LinkedIn'),
      ]),
    ).toMatchObject({ name: 'Ali Hassan', company: 'Inntelo AI' });
  });

  it('compares the slug case-insensitively', () => {
    expect(profileFromResult('ALI-HASSAN-1A2B', results)?.name).toBe('Ali Hassan');
  });
});

describe('lookupLinkedInProfile', () => {
  it('runs ONE search for the profile address and parses the match', async () => {
    const search = vi
      .fn()
      .mockResolvedValue([
        hit('https://www.linkedin.com/in/guillaume-faury', 'Guillaume Faury - Airbus | LinkedIn'),
      ]);
    const profile = await lookupLinkedInProfile({
      search,
      url: 'https://www.linkedin.com/in/guillaume-faury/?utm=x',
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toBe('"linkedin.com/in/guillaume-faury"');
    expect(profile).toMatchObject({ name: 'Guillaume Faury', company: 'Airbus' });
  });

  it('does not search for a link that is not a profile', async () => {
    const search = vi.fn();
    expect(await lookupLinkedInProfile({ search, url: 'https://example.com/in/x' })).toBeNull();
    expect(search).not.toHaveBeenCalled();
  });
});
