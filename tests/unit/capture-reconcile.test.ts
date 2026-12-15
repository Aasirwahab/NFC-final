import { describe, expect, it } from 'vitest';
import {
  linkedinAnswerStillWanted,
  classifyLink,
  latinNameFor,
  reconcileCard,
  withJobTitle,
  type FormValues,
} from '@/lib/capture/reconcile';
import { NO_CARD } from '@/lib/capture/card';

const empty: FormValues = { name: '', company: '', email: '', phone: '', website: '' };

describe('reconcileCard', () => {
  it('fills what is empty', () => {
    const r = reconcileCard(empty, { ...NO_CARD, name: 'Tom Hughes', email: 'tom@hughes.co.uk' });
    expect(r.fill).toEqual({ name: 'Tom Hughes', email: 'tom@hughes.co.uk' });
    expect(r.conflicts).toEqual([]);
  });

  it('ticks values that are the same thing written differently', () => {
    const r = reconcileCard(
      {
        name: 'tom  hughes',
        company: 'Hughes Legal Limited',
        email: 'Tom@Hughes.co.uk',
        phone: '+44 7700 900123',
        website: 'https://www.hugheslegal.co.uk/about',
      },
      {
        ...NO_CARD,
        name: 'Tom Hughes',
        company: 'Hughes Legal LLP',
        email: 'tom@hughes.co.uk',
        phone: '07700 900123',
        website: 'hugheslegal.co.uk',
      },
    );
    expect(r.matched.sort()).toEqual(['company', 'email', 'name', 'phone', 'website']);
    expect(r.fill).toEqual({});
    expect(r.conflicts).toEqual([]);
  });

  it('asks when they differ, never overwrites, and catches a misspelling', () => {
    const r = reconcileCard(
      { ...empty, name: 'Zaid Zamer', company: 'Webvoxel' },
      { ...NO_CARD, name: 'Zaidh Zameer', company: 'Webvoxel' },
    );
    expect(r.conflicts).toEqual([{ field: 'name', typed: 'Zaid Zamer', card: 'Zaidh Zameer' }]);
    expect(r.matched).toEqual(['company']);
    expect(r.fill).toEqual({});
  });

  it('ignores fields the card did not print', () => {
    expect(reconcileCard({ ...empty, name: 'A B' }, NO_CARD)).toEqual({
      fill: {},
      matched: [],
      conflicts: [],
    });
  });
});

describe('reconcileCard edge cases', () => {
  it('does not treat different area codes as the same phone', () => {
    const r = reconcileCard(
      { ...empty, phone: '020 7123 4567' },
      { ...NO_CARD, phone: '030 7123 4567' },
    );
    expect(r.matched).toEqual([]);
    expect(r.conflicts).toHaveLength(1);
  });

  it('keeps non-Latin names apart', () => {
    const r = reconcileCard({ ...empty, name: '李明' }, { ...NO_CARD, name: '王伟' });
    expect(r.conflicts).toHaveLength(1);
  });
});

describe('international phone numbers', () => {
  const match = (a: string, b: string) =>
    reconcileCard({ ...empty, phone: a }, { ...NO_CARD, phone: b }).matched.length === 1;

  it('does not equate two different country codes with the same national digits', () => {
    expect(match('+49 30 123456', '+33 30 123456')).toBe(false);
    expect(match('0049 30 123456', '+33 30 123456')).toBe(false);
  });

  it('still equates the same international number written differently', () => {
    expect(match('+49 30 123456', '0049 30 123456')).toBe(true);
    expect(match('+44 (0) 7700 900123', '+44 7700 900123')).toBe(true);
  });

  it('keeps the last-10 rule when either side has no international prefix', () => {
    expect(match('07700 900123', '+44 7700 900123')).toBe(true);
    expect(match('+44 7700 900123', '07700 900123')).toBe(true);
  });
});

describe('classifyLink', () => {
  it('routes LinkedIn profiles, with or without a scheme', () => {
    expect(classifyLink('https://uk.linkedin.com/in/zaid-z/?trk=x')).toEqual({
      kind: 'linkedin',
      value: 'https://www.linkedin.com/in/zaid-z',
    });
    expect(classifyLink('linkedin.com/in/zaid-z')?.kind).toBe('linkedin');
  });

  it('routes an obvious website link', () => {
    expect(classifyLink('https://www.webvoxel.co.uk/team')).toEqual({
      kind: 'website',
      value: 'webvoxel.co.uk',
    });
    expect(classifyLink('www.webvoxel.co.uk')?.kind).toBe('website');
  });

  it('leaves ordinary text, emails and company pages alone', () => {
    for (const t of [
      'Webvoxel',
      'Booking.com',
      'a@b.co',
      'hello world',
      '',
      'https://linkedin.com/company/x',
    ]) {
      expect(classifyLink(t)).toBeNull();
    }
  });
});

describe('withJobTitle', () => {
  it('keeps a scanned job title with the lead, once', () => {
    expect(withJobTitle('', 'Head of Sales')).toBe('Job title: Head of Sales');
    expect(withJobTitle('Met at stand 4', 'Head of Sales')).toBe(
      'Met at stand 4\nJob title: Head of Sales',
    );
    expect(withJobTitle('Job title: head of sales', 'Head of Sales')).toBe(
      'Job title: head of sales',
    );
  });
  it('does nothing without a title or room', () => {
    expect(withJobTitle('x', null)).toBe('x');
    const full = 'a'.repeat(495);
    expect(withJobTitle(full, 'Director')).toBe(full);
  });
});

describe('latinNameFor', () => {
  const card = { name: '王小明', name_latin: 'Wang Xiaoming' };

  it('brings the romanisation back when the card name is taken', () => {
    expect(latinNameFor('王小明', card)).toEqual({ forName: '王小明', alt: 'Wang Xiaoming' });
  });

  it('gives none for a different typed name, or a card without one', () => {
    expect(latinNameFor('李明', card)).toBeNull();
    expect(latinNameFor('王小明', { name: '王小明', name_latin: null })).toBeNull();
  });
});

describe('linkedinAnswerStillWanted (a lookup that finishes late)', () => {
  const asked = 'https://www.linkedin.com/in/ali';
  it('is wanted while the field still holds that link, however it is written', () => {
    expect(linkedinAnswerStillWanted(asked, 'linkedin.com/in/ali/')).toBe(true);
    expect(linkedinAnswerStillWanted(asked, asked)).toBe(true);
  });
  it('is dropped once the field was cleared, changed or holds something else', () => {
    expect(linkedinAnswerStillWanted(asked, '')).toBe(false);
    expect(linkedinAnswerStillWanted(asked, 'https://www.linkedin.com/in/bob')).toBe(false);
    expect(linkedinAnswerStillWanted(asked, 'not a link')).toBe(false);
  });
});
