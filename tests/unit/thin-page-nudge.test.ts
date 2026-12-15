import { describe, expect, it } from 'vitest';
import { thinPageNudge } from '@/lib/cards/screen';

describe('thinPageNudge', () => {
  it('says nothing for a full page or no data', () => {
    expect(thinPageNudge({ photo: false, title: false, contact: false })).toBeNull();
    expect(thinPageNudge(undefined)).toBeNull();
  });
  it('names one gap', () => {
    expect(thinPageNudge({ photo: true, title: false, contact: false })).toBe(
      'Your page is thin. Add a photo in Setup',
    );
  });
  it('names at most two gaps', () => {
    expect(thinPageNudge({ photo: true, title: false, contact: true })).toBe(
      'Your page is thin. Add a photo and a booking link or phone in Setup',
    );
    expect(thinPageNudge({ photo: true, title: true, contact: true })).toBe(
      'Your page is thin. Add a photo and a job title in Setup',
    );
  });
});
