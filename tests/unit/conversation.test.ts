import { expect, it } from 'vitest';
import { conversation, nextQuestion, type Intent } from '@/lib/domain/conversation';
import { pitchPrompt } from '@/lib/enrich/prompts';
import { draftForChannel } from '@/lib/followup/draft';
import { V8_BRIEF } from './v8-brief';

it.each(Object.keys(nextQuestion) as Intent[])(
  'carries %s through pitch and channel drafts',
  (intent) => {
    const mode = conversation(' ' + intent.toUpperCase() + ': regional events');
    expect(mode).toEqual({ intent, topic: 'regional events' });
    for (const sweet of [true, false]) {
      const { instructions, prompt } = pitchPrompt(
        { ...V8_BRIEF, intent, customProblem: 'regional events' },
        [],
        null,
        sweet,
      );
      expect(instructions).toContain(nextQuestion[intent]);
      expect(instructions).not.toMatch(/call_to_action|one chosen service/i);
      expect(prompt).not.toContain(V8_BRIEF.privateNote!);
      expect(prompt).toContain('regional events');
    }
    for (const channel of ['email', 'linkedin', 'whatsapp', 'text'] as const) {
      const draft = draftForChannel(channel, {
        intent,
        problem: 'RAW NOTES',
        repFullName: 'Sam',
        prospectName: 'Jess',
        businessName: null,
        eventName: 'Expo',
      })!;
      expect(draft.text).toContain(nextQuestion[intent]);
      expect(draft.text).not.toMatch(/raw notes|next week|minutes/i);
      if (channel === 'linkedin') expect(draft.text.length).toBeLessThanOrEqual(200);
    }
  },
);
it('does not infer intent from role or prose', () => {
  for (const note of [
    null,
    'not an investor',
    'Investor relations software',
    'Discussed partnership: no',
    'constructor: hello',
  ])
    expect(conversation(note)).toBeUndefined();
});

it('rejects a forced sales meeting even when a question is present', async () => {
  const { qualityGate } = await import('@/lib/enrich/gate');
  const verdict = qualityGate('Can we book a meeting about your problem?', {
    ...V8_BRIEF,
    intent: 'networking',
  });
  expect(verdict.failures.some((f) => f.check === 'sales_framing')).toBe(true);
});
