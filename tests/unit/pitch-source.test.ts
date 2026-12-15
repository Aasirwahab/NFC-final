import { describe, expect, it } from 'vitest';
import { pitchSourceLabel } from '@/lib/landing/pitch-source';

describe('pitchSourceLabel', () => {
  it('says "from our chat" when a topic was chosen', () => {
    expect(pitchSourceLabel({ problems: ['Idle machines'], customProblems: null })).toBe(
      'From our chat',
    );
  });
  it('says "from our chat" when only a typed note exists, without returning it', () => {
    const label = pitchSourceLabel({ problems: [], customProblems: 'private words' });
    expect(label).toBe('From our chat');
    expect(label).not.toContain('private');
  });
  it('says "from your card" when nothing was captured', () => {
    expect(pitchSourceLabel({ problems: [], customProblems: null })).toBe(
      'Your note · from your card',
    );
    expect(pitchSourceLabel({ problems: ['  ', ''], customProblems: '   ' })).toBe(
      'Your note · from your card',
    );
  });
});
