import { describe, expect, it } from 'vitest';
import { PITCH_STYLE_IDS, PITCH_STYLES, legacyTone } from '@/lib/domain/pitch-style';
import type { Brief } from '@/lib/enrich/brief';
import { finishV14, pitchPromptV14, qualityGateV14 } from '@/lib/enrich/pitch-v14';

const SAMPLE =
  'Morning Dave, cracking to catch up. I had a proper think about the van booking and reckon we sort it before Easter, no drama.';

const brief: Brief = {
  revision: 7,
  prospect: { firstName: 'Mara', company: 'Lindqvist Bakehouse' },
  problems: [],
  primaryProblem: 'Misses phone orders at lunch rush',
  customProblem: 'Misses phone orders at lunch rush, customers go elsewhere. No new till.',
  niche: null,
  privateNote: 'Husband had a stroke in October',
  guidance: null,
  rep: { firstName: 'Priya', fullName: 'Priya Anand', title: 'Founder', language: 'en-GB' },
  voice: { tone: 'warm', style: 'warm', sample: SAMPLE, hook: null, avoid: [] },
  business: {
    name: 'Tidewell Studio',
    tagline: null,
    services: ['Website rebuilds'],
    pricing: null,
    knowledge: 'about: A three-person studio for small businesses.',
  },
  facts: ['Lindqvist Bakehouse has two shops in Whitby.'],
  personFacts: ['Current role: Owner'],
  eventName: 'Harbourside Fair',
  cta: 'Book 15 minutes to talk it through',
};
const good = finishV14(PITCH_STYLES.warm.example, 'Priya');
const checks = (text: string, b = brief) => qualityGateV14(text, b).failures.map((f) => f.check);
/** The good note with one sentence added before its question. */
const plus = (sentence: string) => good.replace('Roughly how', `${sentence} Roughly how`);

describe('styles', () => {
  it.each(PITCH_STYLE_IDS.filter((id) => id !== 'mine'))(
    'the %s example in Settings passes the real checks',
    (id) => {
      expect(checks(finishV14(PITCH_STYLES[id].example, 'Priya'))).toEqual([]);
    },
  );

  it('gives every style different instructions and the same rules', () => {
    const prompts = PITCH_STYLE_IDS.map(
      (style) => pitchPromptV14({ ...brief, voice: { ...brief.voice, style } }).instructions,
    );
    expect(new Set(prompts).size).toBe(PITCH_STYLE_IDS.length);
    for (const text of prompts) expect(text).toContain('State only what is in the brief');
  });

  it('sends the writing sample for "like me" only, and falls back when it is too short', () => {
    const write = (style: 'warm' | 'mine', sample: string) =>
      pitchPromptV14({ ...brief, voice: { ...brief.voice, style, sample } });
    expect(write('mine', SAMPLE).prompt).toContain('writing_sample');
    expect(write('warm', SAMPLE).prompt).not.toContain('Dave');
    expect(write('mine', 'Too short')).toEqual(write('warm', 'Too short'));
  });

  it('maps the new styles onto the tones the older prompts know', () => {
    expect(PITCH_STYLE_IDS.map(legacyTone)).toEqual([
      'warm',
      'direct',
      'formal',
      'warm',
      'formal',
      'warm',
    ]);
  });
});

describe('what the writer sees', () => {
  it('never the private note, public research, profile facts or the event', () => {
    const { prompt } = pitchPromptV14(brief);
    for (const secret of ['stroke', 'Whitby', 'Owner', 'Harbourside'])
      expect(prompt).not.toContain(secret);
  });

  it('the one-line offer, which still cannot prove a credential', () => {
    const b = { ...brief, voice: { ...brief.voice, hook: 'Award-winning order forms for cafes' } };
    expect(pitchPromptV14(b).prompt).toContain('offer_in_their_words');
    expect(checks(plus('Our award-winning order forms help.'), b)).toContain('unsupported_claim');
  });

  it('retry reasons never repeat a gate detail', () => {
    const { instructions } = pitchPromptV14(brief, [
      { check: 'references_problem', detail: 'SECRET words' },
    ]);
    expect(instructions).toContain('REJECTED');
    expect(instructions).not.toContain('SECRET');
  });
});

describe('the checks', () => {
  it.each([
    ['a public fact they never told us', 'Two shops in Whitby must be busy.', 'invented_detail'],
    ['an invented number', 'That could be 40 orders a week.', 'invented_detail'],
    ['a name from the writing sample', 'Ask Dave about it.', 'invented_detail'],
    ['made-up experience', 'We have helped other bakeries with this.', 'invented_detail'],
    ['asking for a meeting', 'Happy to have a quick 15-minute chat.', 'sales_framing'],
    ['brochure talk', 'We offer seamless ordering.', 'sales_framing'],
    ['a second question', 'Does that sound right?', 'no_closing_question'],
    ['a person from the sample who starts a sentence', 'Dave can help.', 'invented_detail'],
    ['a pointer to the page', 'My calendar is below.', 'sales_framing'],
    ['naming a website they never raised', 'Put it on your website.', 'tracking_hint'],
    ['a hint of tracking', 'I noticed the queue online.', 'tracking_hint'],
    ['a run copied from the sample', 'I had a proper think about the van booking.', 'echoes_input'],
  ])('rejects %s', (_, sentence, check) => {
    expect(checks(plus(sentence))).toContain(check);
  });

  it('rejects a stock opener and a missing question', () => {
    expect(checks(`It was good to meet you. ${good}`)).toContain('placeholder_or_tell');
    expect(checks(good.replace(/Roughly.*\?/, 'Missed calls add up.'))).toContain(
      'no_closing_question',
    );
  });

  it('lets a clinic talk about its own online booking, and a call they agreed be named', () => {
    const clinic = {
      ...brief,
      customProblem: 'Needs online booking and reminders before the clinic opens.',
    };
    const note =
      'Opening a clinic without online booking means every reminder lands on you. Start with the two appointment types people ask for most, and get those bookable first. The rest can follow once the doors are open. Which one fills up fastest?';
    expect(checks(note, clinic)).toEqual([]);
    const agreed = { ...brief, customProblem: `${brief.customProblem} Agreed a call on Tuesday.` };
    expect(checks(plus('We can have a quick call on Tuesday as planned.'), agreed)).toEqual([]);
  });

  it.each([
    'Put a short note on your page asking callers to text when nobody has time to talk.',
    'Ask callers to book a 10-minute slot instead.'.replace('10-minute ', ''),
    'Your team could then call them back after the rush.',
  ])('does not mistake advice about their own customers for a meeting ask: %s', (sentence) => {
    expect(checks(plus(sentence))).toEqual([]);
  });

  it('a coffee shop that misses a call has not agreed to a meeting', () => {
    const shop = { ...brief, customProblem: 'Runs a coffee shop and missed a call at lunch rush.' };
    expect(checks(plus('Shall we have a quick call?'.replace('?', '.')), shop)).toContain(
      'sales_framing',
    );
  });

  it.each([
    [
      'Wants fewer missed call dropouts at lunch rush.',
      'Fancy a quick call to walk through it.',
      'sales_framing',
    ],
    [
      'Most customers find calling at lunch rush hard.',
      'We have helped clients with this before.',
      'invented_detail',
    ],
  ])(
    'their own words never excuse an ask or made-up experience: %s',
    (customProblem, line, check) => {
      expect(checks(plus(line), { ...brief, customProblem })).toContain(check);
    },
  );

  it('allows general advice about their customers and a question about a missed call', () => {
    expect(checks(plus('Most customers find texting simpler than a voicemail.'))).toEqual([]);
    expect(checks(good.replace(/Roughly.*\?/, 'Would you say a missed call hurts sales?'))).toEqual(
      [],
    );
  });

  it('an event name proves nothing', () => {
    const b = { ...brief, eventName: 'Award-winning Cafe Expo' };
    expect(checks(plus('An award-winning trick is a short voicemail.'), b)).toContain(
      'unsupported_claim',
    );
  });

  it('may name their website once they raised it', () => {
    const site = { ...brief, customProblem: 'Phone orders at lunch rush. Website is out of date.' };
    expect(checks(plus('Your website could say so too.'), site)).toEqual([]);
  });

  it('accepts two honest lines when little was captured, and rejects padding', () => {
    const thin = { ...brief, customProblem: 'Wants a quote.', primaryProblem: 'Wants a quote' };
    expect(
      checks('You asked about a quote, and I want to get it right. What is it for?', thin),
    ).toEqual([]);
    expect(checks(`${good} ${good}`, thin)).toContain('length');
  });
});

it('tidies the greeting, dashes and sign-off without another model call', () => {
  expect(
    finishV14('Hi Mara,\n\nmissed calls — they add up. How many?\n\n— Priya A.', 'Priya'),
  ).toBe('Missed calls, they add up. How many?\n\n— Priya');
  expect(finishV14('  ', 'Priya')).toBe('');
});
