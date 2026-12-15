import { describe, expect, it } from 'vitest';
import { privateNoteFrom } from '@/lib/enrich/brief';

describe('privateNoteFrom', () => {
  it('leaves the scanned job title out of the private note', () => {
    expect(privateNoteFrom('Arsenal fan\nJob title: Sales Director')).toBe('Arsenal fan');
    expect(privateNoteFrom('Job title: Founder')).toBeNull();
    expect(privateNoteFrom(null)).toBeNull();
  });
  it('keeps a long "Job title:" line private (only a short scanned title is a fact)', () => {
    const long = `Job title: ${'going through a hard divorce and may sell the firm '.repeat(2)}`;
    expect(privateNoteFrom(long)).toBe(long.trim());
  });
});
