import { describe, expect, it } from 'vitest';
import {
  BODY_MAX_WORDS,
  BODY_MIN_WORDS,
  composeDraft,
  renderMessage,
  sameRecipient,
  sourceKey,
} from '@/lib/autopilot/message';
import { wordCount } from '@/lib/domain/pitch';
import { baseFacts, type FactsPatch } from '../helpers/autopilot';

const PITCH = `Hi Tom,

It was good to meet you at Plant Hire Expo. You said idle machines are hard to see until the invoice lands. One thing worth trying this week: list every machine that has not moved for five days and ask each site why. It usually takes an hour. Which site would you start with? If it is useful, pick a time below.

— Sam`;
const withPitch = (patch: FactsPatch = {}) =>
  baseFacts({
    ...patch,
    session: { enrichment_status: 'completed', generated_pitch: PITCH, ...patch.session },
  });
const render = (facts = withPitch(), draft = composeDraft('first', facts)) =>
  renderMessage({
    facts,
    draft,
    to: 'tom.smith@buildrite.co.uk',
    appUrl: 'https://app.example',
    optOutToken: 'TOKEN',
    idempotencyKey: '44444444-4444-4444-8444-444444444444',
  });

describe('the words', () => {
  const cases: [string, ReturnType<typeof baseFacts>][] = [
    ['with a pitch', withPitch()],
    [
      'with the rep’s own pitch',
      baseFacts({
        session: {
          rep_pitch:
            'I will send the tracker comparison we talked about. Which depot should I start with?',
        },
      }),
    ],
    ['with a topic only', baseFacts()],
    [
      'with a typed conversation only',
      baseFacts({ session: { problems: [], has_typed_conversation: true } }),
    ],
    ['without a card or event', baseFacts({ card: null, event_name: 'Unsorted' })],
    [
      'with a very long pitch',
      withPitch({ session: { generated_pitch: `${'word '.repeat(95)}. Short one.` } }),
    ],
    [
      'with very long sentences',
      withPitch({ session: { generated_pitch: `${'word '.repeat(50)}. ${'more '.repeat(50)}.` } }),
    ],
  ];
  it.each(cases)('%s: 40 to 80 words, both messages', (_, facts) => {
    for (const kind of ['first', 'nudge'] as const) {
      const words = wordCount(composeDraft(kind, facts).body);
      expect(words, composeDraft(kind, facts).body).toBeGreaterThanOrEqual(BODY_MIN_WORDS);
      expect(words, composeDraft(kind, facts).body).toBeLessThanOrEqual(BODY_MAX_WORDS);
    }
  });

  it('uses the checked pitch once, without its greeting, sign-off or page words', () => {
    const { body, subject } = composeDraft('first', withPitch());
    expect(subject).toBe('Good to meet you at Plant Hire Expo');
    expect(body).toMatch(/^Hi Tom,\n\nGood to meet you at Plant Hire Expo\./);
    expect(body).toContain('One thing worth trying this week');
    expect(body.match(/good to meet you/gi)).toHaveLength(1);
    expect(body).not.toMatch(/below|—/);
    expect(body.endsWith('\n\nSam')).toBe(true);
  });

  it('never names the filing label as somewhere they met, or a page that does not exist', () => {
    const facts = baseFacts({ card: null, event_name: 'Unsorted' });
    const text = render(facts, composeDraft('first', facts)).text;
    expect(text).not.toMatch(/unsorted|page/i);
    expect(text).toContain("You're getting this because we met.");
  });

  it('ignores an unfinished pitch', () =>
    expect(
      composeDraft(
        'first',
        baseFacts({ session: { enrichment_status: 'processing', generated_pitch: 'Old words.' } }),
      ).body,
    ).not.toContain('Old words'));
});

describe('what goes out', () => {
  it('carries the links, who, why, and the way out', () => {
    const { text, html, headers, from, messageId } = render();
    for (const part of [
      'Your page: https://app.example/c/ABCD2345',
      'Book a time: https://cal.com/sam-example/15min',
      'Connect on LinkedIn: https://www.linkedin.com/in/sam-rivera-example',
      'Sam Rivera · Account Manager · Example Fleet Ltd',
      "You're getting this because we met at Plant Hire Expo.",
      "Don't email me again: https://app.example/u/TOKEN",
    ])
      expect(text).toContain(part);
    expect(headers).toEqual({
      'List-Unsubscribe': '<https://app.example/api/autopilot/unsubscribe/TOKEN>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(from).toEqual({ name: 'Sam Rivera', address: 'sam@examplefleet.co.uk' });
    expect(messageId).toBe('<44444444-4444-4444-8444-444444444444@examplefleet.co.uk>');
    expect(html).toContain('href="https://app.example/u/TOKEN"');
  });

  it('has no tracking pixel or image', () =>
    expect(render().html).not.toMatch(/<img|pixel|open\?/i));

  it('escapes what people typed', () => {
    const facts = baseFacts({ session: { prospect_name: 'Tom <b>' }, business_name: 'A & "B"' });
    const { html } = render(facts, { subject: 's', body: '<script>x</script>' });
    expect(html).not.toMatch(/<script|<b>/);
    expect(html).toContain('A &amp; &quot;B&quot;');
  });

  it('leaves out links that are not set or not safe', () => {
    const facts = baseFacts({ rep: { booking_url: 'http://plain.example', linkedin_url: null } });
    expect(render(facts, composeDraft('first', facts)).text).not.toMatch(/Book a time|LinkedIn/);
  });
});

describe('sourceKey', () => {
  it('tells new words from a new person', () => {
    const facts = baseFacts();
    const draft = composeDraft('first', facts);
    const key = sourceKey(facts, 'tom@x.co', draft);
    expect(sourceKey(facts, 'TOM@x.co', draft)).toBe(key);
    expect(sameRecipient(key, sourceKey(facts, 'tom@x.co', { ...draft, body: 'New' }))).toBe(true);
    expect(sameRecipient(key, sourceKey(facts, 'tim@x.co', draft))).toBe(false);
    expect(
      sameRecipient(
        key,
        sourceKey(baseFacts({ session: { prospect_name: 'Tim Smith' } }), 'tom@x.co', draft),
      ),
    ).toBe(false);
    expect(sameRecipient(null, key)).toBe(false);
  });
});

it('uses the saved offer before shared page and booking links, with no invented conversation', () => {
  const facts = baseFacts({
    offer: {
      headline: 'Make hiring simpler',
      price: '£90 per month',
      example: 'https://example.test/work',
      steps: [],
    },
    session: { problems: [] },
  });
  const { body } = composeDraft('first', facts);
  expect(wordCount(body)).toBeGreaterThanOrEqual(40);
  expect(wordCount(body)).toBeLessThanOrEqual(80);
  expect(body).not.toMatch(/conversation|talked|left off/);
  expect(render(facts, composeDraft('first', facts)).text).toMatch(
    /Make hiring simpler[\s\S]*£90 per month[\s\S]*https:\/\/example.test\/work[\s\S]*Your page:[\s\S]*Book a time:/,
  );
});

it('reuses the offer email wording in the hand-written composer and practice preview', async () => {
  const { draftForChannel } = await import('@/lib/followup/draft');
  const { practicePreview, PRACTICE_PERSON } = await import('@/lib/rep/practice');
  const offer = {
    topic: 'Planning',
    headline: 'Get Fridays back',
    price: '£90 per month',
    example: 'https://example.test/work',
    steps: [],
    isDefault: true,
  };
  const facts = baseFacts({
    offer,
    event_name: PRACTICE_PERSON.event,
    session: { prospect_name: PRACTICE_PERSON.name, problems: [offer.topic] },
    rep: { full_name: 'Alex Example' },
  });
  const expected = composeDraft('first', facts);
  const composer = draftForChannel('email', {
    offer,
    prospectName: PRACTICE_PERSON.name,
    eventName: PRACTICE_PERSON.event,
    repFullName: 'Alex Example',
    problem: offer.topic,
    businessName: null,
  });
  expect(composer).toEqual({ text: expected.body, subject: expected.subject });
  expect(practicePreview('Alex Example', null, [offer]).followup?.text).toContain(
    expected.body + '\n\nYour page:',
  );
});
