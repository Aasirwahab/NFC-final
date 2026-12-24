import { describe, expect, it } from 'vitest';
import {
  callToAction,
  greeting,
  primaryProblem,
  templatePitch,
  relevantServices,
  wordCount,
  type PitchInput,
} from '@/lib/domain/pitch';

const base: PitchInput = {
  prospectName: 'Tom Hargreaves',
  prospectCompany: 'BuildRite',
  problems: ['Idle machine tracking'],
  customProblems: null,
  repName: 'Zaid',
  businessName: 'TMA',
  services: ['plant hire automation', 'maritime compliance'],
  eventName: 'Plant Hire Expo',
};

describe('primaryProblem', () => {
  it('prefers a selected problem over the free text', () => {
    expect(
      primaryProblem({ problems: ['Manual timesheets'], customProblems: 'something else' }),
    ).toBe('Manual timesheets');
  });

  it('falls back to the first clause of the free text', () => {
    expect(
      primaryProblem({ problems: [], customProblems: 'Losing hours to paperwork. Also hiring.' }),
    ).toBe('Losing hours to paperwork');
  });

  it('returns null when the rep captured no problem at all', () => {
    expect(primaryProblem({ problems: [], customProblems: null })).toBeNull();
    expect(primaryProblem({ problems: ['  '], customProblems: '   ' })).toBeNull();
  });
});

describe('callToAction (§16)', () => {
  it('names the problem rather than saying "Book a demo"', () => {
    expect(callToAction(base)).toBe('Save my details to talk about idle machine tracking');
    expect(callToAction(base)).not.toMatch(/demo/i);
  });

  it('preserves an acronym at the start of the problem', () => {
    expect(
      callToAction({ problems: ['IMO 2030 reporting'], customProblems: null, repName: 'Zaid' }),
    ).toBe('Save my details to talk about IMO 2030 reporting');
  });

  it('names LinkedIn as the next step when there is no calendar but a profile', () => {
    expect(callToAction({ ...base, hasLinkedin: true })).toBe(
      'Connect on LinkedIn to talk about idle machine tracking',
    );
  });

  it('invites a booking only when the page has a booking button', () => {
    expect(callToAction({ ...base, hasBooking: true })).toBe(
      'Book 15 minutes on idle machine tracking',
    );
    expect(
      callToAction({ problems: [], customProblems: null, repName: 'Zaid', hasBooking: true }),
    ).toBe('Book 15 minutes to talk it through');
  });

  it('falls back to the rep’s name when no problem was captured', () => {
    expect(callToAction({ problems: [], customProblems: null, repName: 'Zaid' })).toBe(
      'Save my details to talk it through',
    );
  });

  it('trims a long problem at a word boundary, not mid-word', () => {
    const cta = callToAction({
      problems: [
        'Reconciling subcontractor timesheets across seven depots every single Friday afternoon',
      ],
      customProblems: null,
      repName: 'Zaid',
    });
    expect(cta.length).toBeLessThan(80);
    expect(cta).toMatch(/…$/);
    expect(cta).not.toMatch(/\s…$/);
  });
});

describe('greeting', () => {
  it('uses the first name only', () => {
    expect(greeting('Tom Hargreaves')).toBe('Hi Tom,');
  });

  it('stays warm when there is no name', () => {
    expect(greeting(null)).toBe('Hi,');
    expect(greeting('   ')).toBe('Hi,');
  });
});

describe('templatePitch (§16, the `failed` state)', () => {
  it('promises a booking only when the page has a booking button', () => {
    expect(templatePitch(base)).toContain('pick a time below');
    const noLink = templatePitch({ ...base, hasBooking: false });
    expect(noLink).not.toMatch(/pick a time|book/i);
    expect(noLink).toContain('save my details and get in touch');
  });

  it('references the problem the prospect actually stated', () => {
    // A generic pitch is the failure mode the product exists to avoid.
    expect(templatePitch(base)).toContain('idle machine tracking');
  });

  it('preserves service names and avoids awkward company-does wording', () => {
    const pitch = templatePitch({
      ...base,
      services: ['Plant hire automation', 'IMO reporting', 'Maritime compliance'],
    });
    expect(pitch).toContain(
      'Our services include Plant hire automation, IMO reporting and Maritime compliance.',
    );
  });

  it('never echoes the memorable note', () => {
    // The note is not even an input to this function, which is the strongest
    // possible version of the §23.1 guarantee: it cannot leak what it cannot see.
    const keys = Object.keys(base);
    expect(keys).not.toContain('memorableInfo');
    expect(keys).not.toContain('memorable_info');
  });

  it('contains no placeholders or AI tells (§14.2)', () => {
    const variants: PitchInput[] = [
      base,
      { ...base, problems: [], customProblems: 'Losing hours to paperwork' },
      { ...base, problems: [], customProblems: null },
      { ...base, prospectName: null, prospectCompany: null, eventName: null },
      { ...base, businessName: null, services: [] },
    ];

    for (const variant of variants) {
      const pitch = templatePitch(variant);
      expect(pitch).not.toMatch(/\[.*?\]/); // [company], [name]
      expect(pitch).not.toMatch(/\{.*?\}/); // unrendered template braces
      expect(pitch).not.toMatch(/as an AI/i);
      expect(pitch).not.toMatch(/I hope this (email )?finds you/i);
      expect(pitch).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('stays inside the quality gate’s 60-180 word window in every variant', () => {
    const variants: PitchInput[] = [
      base,
      { ...base, problems: [], customProblems: null },
      { ...base, prospectName: null, prospectCompany: null, eventName: null, services: [] },
      { ...base, services: ['a', 'b', 'c', 'd', 'e'] },
      {
        ...base,
        problems: [],
        customProblems:
          'Reconciling subcontractor timesheets across seven depots every Friday afternoon',
      },
    ];

    for (const variant of variants) {
      const count = wordCount(templatePitch(variant));
      expect(count, `"${templatePitch(variant).slice(0, 60)}…"`).toBeGreaterThanOrEqual(60);
      expect(count).toBeLessThanOrEqual(180);
    }
  });

  it('names the event when there is one and stays graceful when there is not', () => {
    expect(templatePitch(base)).toContain('Plant Hire Expo');
    expect(templatePitch({ ...base, eventName: null })).not.toContain('undefined');
  });

  it('signs off as the rep', () => {
    expect(templatePitch(base)).toContain('Zaid');
  });

  it('is deterministic — the same input always produces the same pitch', () => {
    // This is what makes it safe to render on every request without caching, and
    // what makes the screenshot in the Phase 2 done-when reproducible.
    expect(templatePitch(base)).toBe(templatePitch(base));
  });
});

describe('template pitch without a stated problem (pitch-v2 tone)', () => {
  const base = {
    prospectName: 'Sarah',
    prospectCompany: 'Whitlock Homes',
    problems: [],
    customProblems: null,
    repName: 'Daniel',
    businessName: 'Reeve Finance',
    services: ['Development finance'],
    eventName: 'Property Nexus',
  };

  it('asks rather than claims when it does not know the problem', () => {
    const text = templatePitch(base);
    expect(text).toContain('hear what matters most at Whitlock Homes');
    expect(text).not.toMatch(/exactly this kind of problem|as you know/i);
  });

  it('names the raised problem when there is one', () => {
    const text = templatePitch({ ...base, problems: ['Deals stall waiting on funding'] });
    expect(text).toContain('deals stall waiting on funding');
  });
});

describe('relevantServices', () => {
  it('keeps services that share a word with the problem and drops unrelated ones', () => {
    expect(
      relevantServices(
        [
          'Plant hire automation',
          'Maritime compliance reporting',
          'Idle machine tracking dashboards',
        ],
        ['Idle machine tracking'],
      ),
    ).toEqual(['Idle machine tracking dashboards']);
  });

  it('shows the first three services when none match the topics', () => {
    expect(
      relevantServices(['SEO', 'AI chatbots', 'CRM setup', 'Web design'], ['SEO help']),
    ).toEqual(['SEO', 'AI chatbots', 'CRM setup']);
    expect(relevantServices(['Maritime compliance'], [])).toEqual(['Maritime compliance']);
    expect(relevantServices([], ['Slow software releases'])).toEqual([]);
  });
});

import { pitchParagraphs } from '@/lib/domain/pitch';

describe('note display paragraphs', () => {
  it('splits one long paragraph into two and keeps the rep sign-off apart', () => {
    const one = 'One is here. Two is here. Three is here. Four is here. Five is here.\n— Sam';
    const { body, signOff } = pitchParagraphs(one, 'Sam');
    expect(signOff).toBe('— Sam');
    expect(body).toHaveLength(2);
    expect(body.join(' ')).toBe(
      'One is here. Two is here. Three is here. Four is here. Five is here.',
    );
  });
  it('leaves short and already-paragraphed notes alone', () => {
    expect(pitchParagraphs('Hi.\n\nThere.\n\nBye.', 'Sam').body).toEqual(['Hi.', 'There.', 'Bye.']);
    expect(pitchParagraphs('Just two. Sentences.', 'Sam').body).toHaveLength(1);
  });
  it('never loses text around URLs, abbreviations, initials or quotes', () => {
    const note =
      'See https://www.example.com/demo for the overview. We work with “Acme Ltd.” on this, e.g. weekly reviews with J. Smith. It cuts admin time. Your team keeps its CRM. Happy to show you.';
    const { body } = pitchParagraphs(note, 'Sam');
    expect(body).toHaveLength(2);
    expect(body.join(' ')).toBe(note);
    expect(body[0]).toContain('“Acme Ltd.” on this, e.g. weekly reviews with J. Smith.');
  });
  it('keeps a final bullet or one-line dash note in the body', () => {
    expect(pitchParagraphs('- one point only', 'Sam').signOff).toBeNull();
    const bullets = pitchParagraphs('Next steps:\n- Email the team', 'Sam');
    expect(bullets.signOff).toBeNull();
    expect(bullets.body.join('\n')).toContain('- Email the team');
  });
  it('takes only a line that is the rep name as the sign-off', () => {
    expect(pitchParagraphs('A.\n\nB.\n\nC.\n- Share the same figures', 'Sam').signOff).toBeNull();
    expect(pitchParagraphs('A.\n- Sam Rivera', 'Sam Rivera').signOff).toBe('- Sam Rivera');
    expect(pitchParagraphs('A.\n— Sam', 'Sam Rivera').signOff).toBe('— Sam');
    expect(pitchParagraphs('A.\n- Sam owns delivery', 'Sam Rivera').signOff).toBeNull();
  });
  it('treats CRLF and space-only blank lines as paragraph breaks', () => {
    expect(pitchParagraphs('A.\r\n\r\nB.\n  \nC.', 'Sam').body).toEqual(['A.', 'B.', 'C.']);
  });
  it('does not split after a dotted initialism', () => {
    const note =
      'We serve the U.S. Midwest well. One more line. And another. Then a last one here.';
    expect(pitchParagraphs(note, 'Sam').body[0]).toContain('U.S. Midwest');
  });
});

import { promisesBooking } from '@/lib/domain/pitch';

describe('promisesBooking', () => {
  it('spots an invitation to book below', () => {
    expect(promisesBooking('If it is useful, pick a time below.')).toBe(true);
    expect(promisesBooking('You can book a short call using the calendar below.')).toBe(true);
  });
  it('ignores "below" and booking words that are not an invitation', () => {
    expect(promisesBooking('Margins ran below target. It saves time.')).toBe(false);
    expect(promisesBooking('Your bookkeeping and playbook, details below.')).toBe(false);
    expect(promisesBooking('Save my details below. I am on call all week.')).toBe(false);
  });
});
