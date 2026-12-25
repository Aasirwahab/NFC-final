import { describe, expect, it } from 'vitest';
import { beforeAfter, chooseArtefact, type ArtefactInput } from '@/lib/landing/artefact';

const base: ArtefactInput = {
  topics: ['Late deliveries'],
  typedConversation: null,
  playbook: null,
  services: ['Delivery planning'],
  showcase: { items: [], quote: null },
};
const checks = ['Name one owner', 'Agree the number that counts', 'Book the review'];
const quote = {
  quote: 'It worked on day one.',
  name: 'Example Customer',
  role: null,
  company: null,
};
const pick = (over: Partial<ArtefactInput>) => chooseArtefact({ ...base, ...over });

describe('which visual is shown', () => {
  it('three steps need three real entries, short enough to read whole', () => {
    expect(pick({ playbook: { why: null, checks } })).toEqual({ kind: 'steps', steps: checks });
    for (const bad of [
      checks.slice(0, 2),
      [...checks.slice(0, 2), '  '],
      [checks[0]!, checks[0]!, checks[1]!],
      [...checks.slice(0, 2), 'x'.repeat(91)],
    ])
      expect(pick({ playbook: { why: null, checks: bad } })).toBeNull();
  });
  it('before and after need both halves from the rep', () => {
    const why = 'Before: two days of typing. After: ready the same night.';
    expect(pick({ playbook: { why, checks: [] } })).toEqual({
      kind: 'before-after',
      before: 'two days of typing.',
      after: 'ready the same night.',
    });
    const takeaway = 'Before: 40 calls a week, after: 12';
    expect(pick({ showcase: { items: [{ title: 'Case', takeaway }], quote: null } })).toMatchObject(
      { before: '40 calls a week', after: '12' },
    );
    for (const text of ['Before: two days', 'After: ready', 'We do it before and after', '', null])
      expect(beforeAfter(text)).toBeNull();
  });
  it('a recap needs a topic, a service about it, and published proof', () => {
    expect(pick({ showcase: { items: [], quote } })).toEqual({
      kind: 'recap',
      topic: 'Late deliveries',
      help: 'Delivery planning',
      proof: 'It worked on day one.',
      proofBy: 'Example Customer',
    });
    expect(pick({})).toBeNull();
    expect(pick({ topics: [], showcase: { items: [], quote } })).toBeNull();
    // None of several services is about the topic: saying one is would be a guess.
    expect(pick({ services: ['Payroll', 'Branding'], showcase: { items: [], quote } })).toBeNull();
    const long = { ...quote, quote: 'x'.repeat(141) };
    expect(pick({ showcase: { items: [], quote: long } })).toBeNull();
  });
  it.each([
    ['investor: seed round', ['Late deliveries']],
    ['networking: old friends', ['Late deliveries']],
    ['personal: family news', ['Late deliveries']],
    [null, ['Hiring a sales lead']],
    [null, ['Looking for investors']],
    ['We talked about recruiting two drivers', []],
    ['She has a new job', ['Late deliveries']],
  ])(
    'is never shown for a personal, investor or hiring chat (%s, %s)',
    (typedConversation, topics) => {
      expect(
        pick({
          typedConversation,
          topics,
          playbook: { why: null, checks },
          showcase: { items: [], quote },
        }),
      ).toBeNull();
    },
  );
  it('is not put off by ordinary sales words', () => {
    expect(pick({ topics: ['Plant hire delays'], playbook: { why: null, checks } })?.kind).toBe(
      'steps',
    );
  });
});
