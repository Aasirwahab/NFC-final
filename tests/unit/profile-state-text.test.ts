import { describe, expect, it } from 'vitest';
import { profileStateText } from '@/lib/enrich/person/state-text';

describe('profileStateText', () => {
  it('describes each state a lookup can end in', () => {
    expect(profileStateText('off')).toMatch(/switched off/);
    expect(profileStateText('not_matched')).toMatch(/could not match/);
    expect(profileStateText('error')).toMatch(/failed/);
    expect(profileStateText('none')).toMatch(/No profile lookup/);
  });
  it('shows nothing for a removed profile', () => {
    expect(profileStateText('removed')).toBeNull();
  });
});
