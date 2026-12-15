import { describe, expect, it } from 'vitest';
import { savedMessage } from '@/lib/capture/saved-message';

describe('savedMessage', () => {
  it('says the page is being put together only when a job was queued', () => {
    expect(savedMessage({ isCardLead: true, hasTopic: true, status: 'queued' })).toMatch(
      /putting their page together/,
    );
    expect(savedMessage({ isCardLead: true, hasTopic: true, status: 'failed' })).not.toMatch(
      /putting their page together/,
    );
  });
  it('says a topic is missing when none was given', () => {
    expect(savedMessage({ isCardLead: true, hasTopic: false, status: 'pending' })).toMatch(
      /Add a topic/,
    );
    expect(savedMessage({ isCardLead: true, hasTopic: false })).toMatch(/Add a topic/);
  });
  it('says research was skipped when the budget is spent or lookups are off', () => {
    expect(savedMessage({ isCardLead: true, hasTopic: true, status: 'failed' })).toMatch(
      /did not start/,
    );
  });
  it('keeps the plain wording for a lead without a card', () => {
    expect(savedMessage({ isCardLead: false, hasTopic: true, status: 'queued' })).toBe(
      'Lead saved.',
    );
  });
});
