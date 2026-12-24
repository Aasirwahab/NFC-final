import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: { CHAT_ENABLED: true } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => false }));

import { ProspectView } from '@/app/c/[code]/legacy-prospect';
import { OwnerCard } from '@/app/c/[code]/legacy-owner';
import styles from '@/app/ui-slice.module.css';
import type { Resolved } from '@/lib/db/landing';

/**
 * What an iPhone is sent, state by state (T-030): the server-rendered markup. Client
 * behaviour (the dock, the form submit) is not run here; what is asserted is what a
 * prospect would see before any script does.
 */

type Prospect = Extract<Resolved, { audience: 'prospect' }>;
type Owner = Extract<Resolved, { audience: 'owner' }>;

const rep: Owner['rep'] = {
  fullName: 'Sam Carter',
  title: 'Sales Director',
  photoUrl: 'https://img.example/sam.jpg',
  bookingUrl: 'https://cal.com/sam/15min',
  linkedinUrl: 'https://www.linkedin.com/in/samcarter',
  callPhone: null,
  whatsappPhone: null,
  contactEmail: null,
  timezone: 'UTC',
  reviewBeforeLive: false,
  followupPrefs: { v: 1, channels: ['whatsapp', 'email', 'call'], phone_off: false },
  contactForm: {
    enabled: true,
    title: 'Share your details with {first}',
    intro: 'So {first} can get back to you. Only {first} sees this.',
    button: 'Share with {first}',
    contactLabel: 'Email or mobile number',
    contactRequired: true as const,
    fields: {
      name: { ask: false, required: false },
      company: { ask: false, required: false },
      jobTitle: { ask: false, required: false },
      message: { ask: true, required: false },
    },
    questions: [],
  },
};
const business = {
  companyName: 'BuildRite',
  tagline: 'Site safety kit delivered next day',
  logoUrl: null,
  services: ['Scaffold inspections', 'Hi-vis workwear'],
  website: 'buildrite.co.uk',
};
const session = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  event_id: 'event-1',
  details_completed_at: '2026-12-01T10:00:00Z',
  prospect_name: 'Tom Hargreaves',
  prospect_company: 'Hargreaves Build',
  problems: ['Late deliveries'],
  custom_problems: null,
  enrichment_status: 'completed',
  generated_pitch: 'Tom, good to meet you.\n\nHere is one idea.',
  rep_pitch: null,
  details_revision: 1,
  pitch_approved_revision: null,
  first_viewed_at: null,
  chat_response_count: 0,
  registered_at: '2026-12-01T09:00:00Z',
  followup_outcome: null,
};
const prospect = (over: Partial<Prospect> = {}, repOver: Partial<Owner['rep']> = {}): Prospect =>
  ({
    audience: 'prospect',
    code: 'ABCDEFGH',
    session,
    view: { state: 'completed', pitch: 'Tom, good to meet you.\n\nHere is one idea.' },
    held: false,
    rep: { ...rep, ...repOver },
    business,
    showcase: { items: [], quote: null },
    eventName: 'Build Expo',
    playbook: null,
    repliesOpen: true,
    booked: false,
    ...over,
  }) as Prospect;
const owner = (over: Partial<Owner> = {}, repOver: Partial<Owner['rep']> = {}): Owner => ({
  audience: 'owner',
  code: 'ABCDEFGH',
  ownerId: session.user_id,
  cardId: 'card-1',
  unverified: false,
  cardStatus: 'available',
  sessionId: null,
  rep: { ...rep, ...repOver },
  business,
  showcase: { items: [], quote: null },
  ...over,
});
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const at = (markup: string, text: string) => {
  const i = markup.indexOf(text);
  expect(i, `"${text}" should be on the page`).toBeGreaterThan(-1);
  return i;
};

const outsideDisclosures = (markup: string) => markup.replace(/<details[\s\S]*?<\/details>/g, '');

describe('contact access', () => {
  it.each([
    { calendar: true, replies: true, booked: false },
    { calendar: false, replies: true, booked: false },
    { calendar: false, replies: false, booked: false },
    { calendar: false, replies: false, booked: true },
    { calendar: true, replies: false, booked: true },
  ])('has one visible vCard, profile and website with %o', ({ calendar, replies, booked }) => {
    const page = html(
      createElement(ProspectView, {
        resolved: prospect(
          { booked, repliesOpen: replies },
          { bookingUrl: calendar ? rep.bookingUrl : null },
        ),
      }),
    );
    const visible = outsideDisclosures(page);
    for (const destination of [
      '/c/ABCDEFGH/contact',
      rep.linkedinUrl!,
      'https://buildrite.co.uk/',
    ]) {
      const href = `href="${destination}"`;
      expect(page.split(href)).toHaveLength(2);
      expect(visible).toContain(href);
    }
  });

  it.each(['pending', 'crafting', 'failed'] as const)(
    'keeps contact exchange available while the note is %s',
    (state) => {
      const page = html(
        createElement(ProspectView, { resolved: prospect({ view: { state }, screenQr: true }) }),
      );
      const visible = outsideDisclosures(page);
      expect(visible).toContain('href="/c/ABCDEFGH/contact"');
      expect(visible).toContain('id="page-action-linkedin"');
      expect(page).not.toContain('Anyone with this link can view this page');
      expect(page).not.toContain('Here is one idea.');
    },
  );

  it('does not offer missing links or leave an empty disclosure on a save-only page', () => {
    const page = html(
      createElement(ProspectView, {
        resolved: prospect(
          { business: null, repliesOpen: false },
          { bookingUrl: null, linkedinUrl: null },
        ),
      }),
    );
    expect(page).toContain('href="/c/ABCDEFGH/contact"');
    expect(page).not.toContain('id="page-action-linkedin"');
    expect(page).not.toContain('More ways to connect');
    expect(page).not.toContain('buildrite.co.uk');
  });
});

describe('published work and preview safety', () => {
  const showcase: Prospect['showcase'] = {
    items: [
      {
        id: 'example',
        kind: 'link',
        title: 'Project example',
        url: 'https://example.org/project',
        takeaway: null,
      },
    ],
    quote: null,
  };
  it('links to published work before the note and keeps it in a closed row before the form', () => {
    const page = html(createElement(ProspectView, { resolved: prospect({ showcase }) }));
    const visible = outsideDisclosures(page);
    expect(at(visible, 'href="#portfolio"')).toBeLessThan(at(visible, 'good to meet you'));
    expect(visible).not.toContain('Project example');
    expect(at(page, 'id="portfolio"')).toBeLessThan(at(page, 'Project example'));
    expect(at(page, 'Project example')).toBeLessThan(at(page, 'Share your details with Sam'));
    expect(page.match(/href="https:\/\/example.org\/project"/g)).toHaveLength(1);
  });
  it('keeps quote-only work reachable and suppresses an empty portfolio', () => {
    const quote = { quote: 'Delivered exactly on time.', name: null, role: null, company: null };
    const quoted = html(
      createElement(ProspectView, { resolved: prospect({ showcase: { items: [], quote } }) }),
    );
    expect(quoted).toContain('href="#portfolio"');
    expect(quoted).toContain(quote.quote);
    const empty = html(createElement(ProspectView, { resolved: prospect() }));
    expect(empty).not.toContain('href="#portfolio"');
    expect(empty).not.toContain('id="portfolio"');
  });
  it('withholds prospect-specific details, work and forms while the rep reviews the pitch', () => {
    const page = html(
      createElement(ProspectView, { resolved: prospect({ held: true, showcase }) }),
    );
    for (const value of [
      'Hargreaves',
      'Late deliveries',
      'good to meet you',
      'Project example',
      '#portfolio',
      'Share your details with Sam',
      'Book a meeting',
    ])
      expect(page).not.toContain(value);
    expect(page).toContain('Remove my details');
  });
  it.each([true, false])(
    'previews contact choices without launching real actions (held=%s)',
    (held) => {
      const page = html(
        createElement(ProspectView, {
          resolved: prospect(
            { held },
            {
              bookingUrl: null,
              whatsappPhone: '+447700900123',
              callPhone: '+447700900123',
              contactEmail: 'sam@example.org',
            },
          ),
          preview: true,
        }),
      );
      expect(page).toContain('Save Sam’s contact');
      expect(page).toContain('Connect with Sam on LinkedIn');
      for (const value of [
        'href="/c/ABCDEFGH/contact"',
        'href="https://www.linkedin.com/',
        'href="https://wa.me/',
        'href="mailto:',
        'href="tel:',
        'Remove my details',
        'Share your details with Sam',
      ])
        expect(page).not.toContain(value);
    },
  );
});

describe('after a booking', () => {
  const booked = html(
    createElement(ProspectView, { resolved: prospect({ booked: true, repliesOpen: false }) }),
  );
  it('says the prospect is booked in and offers no call request', () => {
    expect(at(booked, 'booked in with')).toBeLessThan(at(booked, '</main>'));
    expect(booked).not.toContain('Insignar Pulse');
    expect(booked).not.toContain('Book a meeting');
    expect(booked).not.toContain('Ask Sam to message you');
    expect(booked).not.toContain('How should Sam reach you?');
    expect(booked).not.toContain('closed to new requests');
  });
  it('shows booked status above the footer even if the rep removed their booking link', () => {
    const withoutCalendar = html(
      createElement(ProspectView, {
        resolved: prospect({ booked: true, repliesOpen: false }, { bookingUrl: null }),
      }),
    );
    expect(at(withoutCalendar, 'booked in with')).toBeLessThan(at(withoutCalendar, '</main>'));
  });
  it('puts the preview booking notice inside the main content', () => {
    const preview = html(createElement(ProspectView, { resolved: prospect(), preview: true }));
    expect(at(preview, 'Their booking calendar opens here')).toBeLessThan(at(preview, '</main>'));
    expect(preview).not.toContain('Book a meeting');
  });
  it('still offers the call request when nothing is booked', () => {
    const open = html(createElement(ProspectView, { resolved: prospect() }));
    expect(open).toContain('Ask Sam to message you');
    expect(open).toContain('How should Sam reach you?');
    expect(open).not.toContain('booked in with');
  });
  it('offers the rep’s channels only: Call appears when Phone is on, never when it is off', () => {
    const on = html(createElement(ProspectView, { resolved: prospect() }));
    expect(on).toMatch(/WhatsApp.*Email.*Call/);
    const off = html(
      createElement(ProspectView, {
        resolved: prospect(
          {},
          { followupPrefs: { v: 1, channels: ['linkedin', 'email', 'call'], phone_off: true } },
        ),
      }),
    );
    expect(off).toMatch(/>LinkedIn<.*>Email</);
    expect(off).not.toContain('03</span>');
    expect(off).not.toContain('>Call<');
  });
});

describe('the full page', () => {
  const page = html(createElement(ProspectView, { resolved: prospect() }));

  it('opens with the rep, the event, the outcome line and the person’s name', () => {
    for (const t of ['Sam Carter', 'Sales Director · BuildRite', 'sam.jpg', 'Hi <bdi>Tom</bdi>'])
      expect(page).toContain(t);
    expect(page).toMatch(/About <mark[^>]*>late deliveries<\/mark>/);
    expect(page).toContain('Build Expo');
    expect(page).toContain('Site safety kit delivered next day');
  });

  it('puts one main button above the note, a repeat in its row, and removal in two places', () => {
    expect(page).toContain('Anyone with this link can view this page');
    expect(at(page, 'Book a meeting')).toBeLessThan(at(page, 'Here is one idea'));
    expect(page.match(/id="page-action-book"/g)).toHaveLength(1);
    expect(outsideDisclosures(page).match(/Book a meeting/g)).toHaveLength(1);
    expect(page.match(/Book a meeting/g)).toHaveLength(2);
    expect(at(page, 'href="#remove-details"')).toBeLessThan(at(page, 'Here is one idea'));
    expect(at(page, 'id="remove-details"')).toBeGreaterThan(at(page, 'Here is one idea'));
  });

  it('keeps Save contact and LinkedIn as secondary links', () => {
    expect(page).toContain('href="/c/ABCDEFGH/contact"');
    expect(page).toContain('Connect with Sam on LinkedIn');
  });

  it('shows a factual trust strip and the rep-enabled details form', () => {
    expect(page).toContain('Shared with Sam only. Stored securely.');
    expect(page).toContain('href="/privacy"');
    expect(page).toContain('buildrite.co.uk');
    expect(page).toContain('Share your details with Sam');
    for (const invented of ['★', 'rated', 'trusted by', 'ISO ', 'Certified', 'reviews'])
      expect(page.toLowerCase()).not.toContain(invented.toLowerCase());
  });

  it('with no calendar, one reply action leads and the secondary links stay visible', () => {
    const noCal = html(
      createElement(ProspectView, { resolved: prospect({}, { bookingUrl: null }) }),
    );
    expect(noCal).toContain('Ask Sam to message you');
    expect(noCal).not.toContain('Book a');
    expect(noCal).not.toContain('Or just reply');
    expect(noCal.match(/id="page-action-reply"/g)).toHaveLength(1);
    expect(outsideDisclosures(noCal)).toContain('id="page-action-save-contact"');
    expect(outsideDisclosures(noCal)).toContain('id="page-action-linkedin"');
    expect(noCal).not.toContain('What would help next');
  });

  it('with a calendar, Book leads and the one secondary is "Ask Sam to message you"', () => {
    expect(page.match(/id="page-action-reply"/g)).toHaveLength(1);
    expect(at(page, 'Book a meeting')).toBeLessThan(at(page, 'id="page-action-reply"'));
    expect(page).toContain('Ask Sam to message you');
    // The trust line, plus one beside each of the two consent lines.
    expect(page.match(/href="\/privacy"/g)).toHaveLength(3);
  });

  it('puts the event line above the greeting', () => {
    expect(at(page, 'Build Expo')).toBeLessThan(at(page, 'Hi <bdi>Tom</bdi>'));
  });

  it('shows direct contact pills only for values that exist, and never an AI label', () => {
    expect(page).not.toContain('Contact directly');
    expect(page.toLowerCase()).not.toContain('ai assistant');
    expect(page).toContain('Ask Sam’s assistant');
    expect(page).toContain('to message you');
    const withContact = html(
      createElement(ProspectView, {
        resolved: prospect(
          {},
          { callPhone: '+44 7700 900123', contactEmail: 'sam@buildrite.co.uk' },
        ),
      }),
    );
    expect(withContact).toContain('href="tel:+447700900123"');
    expect(withContact).toContain('href="mailto:sam@buildrite.co.uk"');
    const bad = html(
      createElement(ProspectView, {
        resolved: prospect({}, { callPhone: 'soon', whatsappPhone: 'soon', contactEmail: 'nope' }),
      }),
    );
    expect(bad).not.toContain('tel:');
    expect(bad).not.toContain('mailto:');
  });

  it('puts the event date in the top caption only when the event is named', () => {
    const dated = html(
      createElement(ProspectView, { resolved: prospect({ eventDate: '2026-03-12' }) }),
    );
    expect(dated).toContain('Build Expo · 12 Mar');
    const noEvent = html(
      createElement(ProspectView, {
        resolved: prospect({ eventName: null, eventDate: '2026-03-12' }),
      }),
    );
    expect(noEvent).not.toContain('12 Mar');
  });

  it('says booking is not set up when the pitch promises it but there is no link', () => {
    const view = {
      state: 'completed',
      pitch: 'Tom, good to meet you.\n\nPick a time below.',
    } as never;
    const note = 'Booking isn’t set up yet. Save Sam’s contact or share your details below.';
    const noCal = html(
      createElement(ProspectView, { resolved: prospect({ view }, { bookingUrl: null }) }),
    );
    expect(noCal).toContain(note);
    expect(html(createElement(ProspectView, { resolved: prospect({ view }) }))).not.toContain(note);
    const plain = html(
      createElement(ProspectView, { resolved: prospect({}, { bookingUrl: null }) }),
    );
    expect(plain).not.toContain(note);
  });

  it('claims nothing about call length when the link does not say', () => {
    const generic = html(
      createElement(ProspectView, {
        resolved: prospect({}, { bookingUrl: 'https://cal.com/sam/intro' }),
      }),
    );
    expect(generic).toContain('Book a meeting');
    expect(generic).not.toMatch(/\d+-min/);
  });

  it('falls back to a plain note line, and no outcome line, when the rep has set neither', () => {
    const bare = html(
      createElement(ProspectView, {
        resolved: prospect({ eventName: null, business: { ...business, tagline: null } }),
      }),
    );
    expect(bare).toContain('A note from Sam');
    expect(bare).not.toContain('Great meeting you');
    expect(bare).not.toContain('Site safety kit');
  });
});

describe('the held page', () => {
  const page = html(
    createElement(ProspectView, {
      resolved: prospect({ held: true, view: { state: 'held' } as never }),
    }),
  );
  it('says it is being prepared, with the contact as the one action and no pitch, booking or form', () => {
    expect(page).toContain('Sam is preparing this page');
    expect(page).toContain('Save Sam’s contact');
    expect(page).toContain('Shared with Sam only. Stored securely.');
    expect(page).not.toContain('Book a');
    expect(page).not.toContain('Share your details');
    expect(page).not.toContain('Here is one idea');
  });

  it('keeps a quiet Save Contact action when direct reply takes the primary spot', () => {
    const held = html(
      createElement(ProspectView, {
        resolved: prospect(
          { held: true, view: { state: 'held' } as never },
          { bookingUrl: null, whatsappPhone: '+447700900123' },
        ),
      }),
    );
    expect(held).toContain('href="https://wa.me/447700900123"');
    const quietActions = held.split(`class="${styles.quietActions}"`)[1]?.split('</div>')[0];
    expect(quietActions).toContain('Save Sam’s contact');
  });
});

describe('the portfolio', () => {
  const page = html(createElement(OwnerCard, { resolved: owner() }));
  it('shows the rep, a dominant booking link, the trust strip and the sharing form', () => {
    expect(page).toContain('Meet Sam');
    expect(page).toContain('Site safety kit delivered next day');
    expect(page).toContain('href="https://cal.com/sam/15min"');
    expect(page).toContain('Book a 15-min call');
    expect(page).toContain('Shared with Sam only. Stored securely.');
    expect(page).toContain('Share your details');
  });
  // The page's main form is the one-field capture; the fuller one waits in its row.
  const form = page.slice(page.indexOf('Share more details'));
  it('asks for name and work email, with phone, company and a note optional and iOS-friendly', () => {
    const tag = (name: string) =>
      form.match(new RegExp(`<(?:input|textarea)[^>]*name="${name}"[^>]*>`))![0];
    expect(tag('name')).toContain('required');
    expect(tag('email')).toContain('required');
    expect(tag('email')).toContain('type="email"');
    expect(tag('email').toLowerCase()).toContain('autocomplete="email"');
    expect(tag('phone')).toContain('type="tel"');
    for (const optional of ['phone', 'company', 'note'])
      expect(tag(optional)).not.toContain('required');
    expect(form).toContain('Work email');
    // The label sits above each field.
    expect(at(form, '>Work email<')).toBeLessThan(at(form, 'name="email"'));
  });
  it('puts the consent line above Send, linked to it, with a hidden honeypot', () => {
    expect(at(form, 'data protection law')).toBeLessThan(at(form, 'type="submit"'));
    const id = form.match(/<p id="([^"]+-consent)"/)![1];
    expect(page).toContain(`aria-describedby="${id}"`);
    expect(page).toMatch(/aria-hidden="true"[^>]*><label[^>]*>Leave this empty/);
    expect(page).toContain('name="hp"');
  });
  it('has a plain data-protection consent line linking the privacy notice', () => {
    expect(page).toContain('data protection law (including GDPR)');
    expect(page).not.toContain('UK GDPR');
    expect(page).toMatch(/<a href="\/privacy">privacy notice<\/a>/);
  });
  it('shows the owner where an external booking link goes', () => {
    const page = html(
      createElement(OwnerCard, {
        resolved: owner({}, { bookingUrl: 'https://calendly.com/sam/intro' }),
      }),
    );
    expect(page).toContain('href="https://calendly.com/sam/intro"');
    expect(page).toContain('Opens calendly.com');
    expect(html(createElement(OwnerCard, { resolved: owner() }))).not.toContain('Opens ');
  });

  it('with no calendar, the contact is the dominant action', () => {
    const noCal = html(createElement(OwnerCard, { resolved: owner({}, { bookingUrl: null }) }));
    expect(noCal).toContain('Save Sam’s contact');
    expect(noCal).not.toContain('Book a');
  });
});

describe('the portfolio extras', () => {
  it('shows the 4-up contact row only for values that exist', () => {
    const none = owner({ business: { ...business, website: null } }, { linkedinUrl: null });
    expect(html(createElement(OwnerCard, { resolved: none }))).not.toContain('Contact directly');
    const page = html(
      createElement(OwnerCard, {
        resolved: owner({}, { callPhone: '+447700900123', contactEmail: 'sam@buildrite.co.uk' }),
      }),
    );
    for (const t of ['tel:+447700900123', 'mailto:sam@buildrite.co.uk', 'LinkedIn', 'Website'])
      expect(page).toContain(t);
  });
  it('says where and when they met, only when there is data', () => {
    const met = { eventName: 'Build Expo', registeredAt: '2026-06-10T13:05:00Z' };
    const page = html(
      createElement(OwnerCard, { resolved: owner({ met }, { timezone: 'Europe/London' }) }),
    );
    expect(page).toContain('We met at Build Expo · 14:05');
    expect(html(createElement(OwnerCard, { resolved: owner() }))).not.toContain('We met at');
  });
  it('shows the writing-a-note banner for a live session with no details, not for a screen card', () => {
    const live = html(createElement(OwnerCard, { resolved: owner({ sessionId: 's1' }) }));
    expect(live).toContain('Sam is writing you a personal note. It appears here.');
    expect(html(createElement(OwnerCard, { resolved: owner() }))).not.toContain('writing you');
    const screen = html(
      createElement(OwnerCard, { resolved: owner({ sessionId: 's1', screenQr: true }) }),
    );
    expect(screen).not.toContain('writing you');
  });
});

describe('a written-but-unverified card', () => {
  const page = html(createElement(OwnerCard, { resolved: owner({ unverified: true }) }));
  it('shows the same portfolio, offers the contact and the sharing form, and is not a dead end', () => {
    expect(page).toContain('Meet Sam');
    expect(page).toContain('href="/c/ABCDEFGH/contact"');
    expect(page).toContain('Share your details');
    expect(page).not.toContain('unavailable');
    expect(page).not.toContain('not been checked');
  });
  it('offers no chat and no tracked actions', () => {
    expect(page).not.toContain('role="dialog"');
    expect(page).not.toContain('/api/chat');
    expect(page).not.toContain('linkedin-opened');
  });
});

it('shows a natural, private fallback when the conversation is the only lead detail', () => {
  const html = renderToStaticMarkup(
    createElement(ProspectView, {
      resolved: prospect({
        eventName: null,
        session: {
          ...session,
          prospect_name: null,
          prospect_company: '  ',
          problems: [],
          custom_problems: 'Exact free-text phrase to keep off the page',
        },
        view: { state: 'failed' },
      }),
    }),
  );
  expect(html).toContain('About our conversation');
  expect(html).toContain('pick up our conversation');
  expect(html).not.toMatch(/Hi ,|undefined|Exact free-text phrase|companyLine/);
});

it('offers WhatsApp first, or direct email as the primary fallback without booking', () => {
  const whatsapp = html(
    createElement(ProspectView, {
      resolved: prospect(
        {},
        { bookingUrl: null, whatsappPhone: '07700 900123', contactEmail: 'sam@buildrite.co.uk' },
      ),
    }),
  );
  expect(whatsapp).toMatch(/href="https:\/\/wa.me\/447700900123">Reply on WhatsApp<\/a>/);
  expect(whatsapp).not.toContain('Book a meeting');
  const email = html(
    createElement(ProspectView, {
      resolved: prospect({}, { bookingUrl: null, contactEmail: 'sam@buildrite.co.uk' }),
    }),
  );
  expect(email).toMatch(/href="mailto:sam@buildrite.co.uk">Email Sam<\/a>/);
  expect(email).not.toContain('Reply on WhatsApp');
});

describe("the rep's own contact form", () => {
  const custom = {
    ...rep.contactForm,
    title: 'Tell {first} what you need',
    intro: 'A line from the rep.',
    button: 'Send it to {first}',
    questions: [
      { id: 'q1', label: 'Which site are you on?', type: 'text', required: false, options: [] },
      {
        id: 'q2',
        label: 'How soon?',
        type: 'choice',
        required: true,
        options: ['This week', 'This month'],
      },
    ],
  } as Owner['rep']['contactForm'];
  const render = (
    over: Record<string, unknown>,
    repOver: Partial<Owner['rep']> = {},
    preview = false,
  ) =>
    html(
      createElement(ProspectView, {
        resolved: prospect(over, { contactForm: custom, ...repOver }),
        preview,
      }),
    );

  it('shows the configured title, intro and questions, in the closed More row', () => {
    const page = render({});
    for (const t of [
      'Tell Sam what you need',
      'A line from the rep.',
      'Which site are you on?',
      'How soon?',
      'This week',
    ])
      expect(page).toContain(t);
    expect(page).not.toContain('Share your details with');
    const outside = outsideDisclosures(page);
    for (const t of ['Tell Sam what you need', 'Which site are you on?', 'This month'])
      expect(outside).not.toContain(t);
  });

  it('is hidden when disabled, held, or in preview', () => {
    for (const page of [
      render({}, { contactForm: { ...custom, enabled: false } }),
      render({ held: true, view: { state: 'held' } as never }),
      render({}, {}, true),
    ])
      expect(page).not.toContain('Tell Sam what you need');
  });
});

it('shows a single tagline and honest next step while waiting without a calendar', () => {
  const pending = html(
    createElement(ProspectView, {
      resolved: prospect({ view: { state: 'pending' }, repliesOpen: false }, { bookingUrl: null }),
      contactKnown: true,
    }),
  );
  expect(pending.split(business.tagline)).toHaveLength(2);
  expect(pending).not.toContain('reply below');
  expect(pending).toContain('Save my contact');
});
