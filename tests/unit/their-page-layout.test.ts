import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: { CHAT_ENABLED: true } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => true }));

import { OwnerCard } from '@/app/c/[code]/legacy-owner';
import { ProspectView } from '@/app/c/[code]/legacy-prospect';
import styles from '@/app/ui-slice.module.css';
import type { ProspectResolved } from '@/lib/db/landing';
import { parseContactForm } from '@/lib/domain/contact-form';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';

/** The shorter page, state by state: what is on screen before anything is opened. */

const rep = {
  fullName: 'Alex Morgan',
  title: 'Founder',
  bookingUrl: 'https://cal.com/alex-fictional/30min',
  linkedinUrl: 'https://www.linkedin.com/in/alex-fictional',
  contactEmail: 'alex@example.com',
  timezone: 'Europe/London',
  contactForm: parseContactForm(null),
  followupPrefs: parseFollowupPrefs(null),
};
const session = {
  id: '11111111-1111-4111-8111-111111111111',
  prospect_name: 'Sarah Lin' as string | null,
  prospect_company: 'Northwind' as string | null,
  problems: ['Late deliveries'],
  custom_problems: null as string | null,
  registered_at: '2026-12-22T19:00:00Z',
  first_viewed_at: null,
  followup_outcome: null as string | null,
};
type Over = {
  page?: Record<string, unknown>;
  rep?: Record<string, unknown>;
  session?: Partial<typeof session>;
};
const make = ({ page = {}, rep: r = {}, session: s = {} }: Over = {}) =>
  ({
    audience: 'prospect',
    code: 'ABCDEFGH',
    view: { state: 'completed', pitch: 'It was good to meet you.\n\nOne team, two weeks.' },
    held: false,
    business: {
      companyName: 'Example Studio',
      tagline: 'One team, two weeks.',
      services: ['Delivery planning'],
      website: null,
    },
    showcase: { items: [], quote: null },
    eventName: 'Example Event',
    eventDate: '2026-12-22',
    playbook: null,
    repliesOpen: true,
    booked: false,
    bookingOpened: false,
    asked: false,
    ...page,
    rep: { ...rep, ...r },
    session: { ...session, ...s },
  }) as unknown as ProspectResolved;
type Props = Omit<Parameters<typeof ProspectView>[0], 'resolved'>;
const render = (over?: Over, props: Props = {}) =>
  renderToStaticMarkup(createElement(ProspectView, { resolved: make(over), ...props }));
const closed = (markup: string) => markup.replace(/<details[\s\S]*?<\/details>/g, '');
const count = (markup: string, text: string) => markup.split(text).length - 1;
const text = (markup: string) => markup.replace(/<[^>]+>/g, '');
const mainButtons = (markup: string) =>
  closed(markup).match(new RegExp(`class="[^"]*(?:${styles.primaryAction}|mainButton)`, 'g')) ?? [];

const view = (state: string) => ({ page: { view: { state } } });
const NOTE = 'Where should Alex send this?';
const MAIN = 'Alex will send you what you talked about';

describe('when there is no note', () => {
  it.each(['pending', 'failed'])('%s: the capture is the one main thing', (state) => {
    const page = render(view(state));
    expect(page).toContain(MAIN);
    expect(mainButtons(page)).toHaveLength(1);
    expect(count(page, 'autoComplete="email"')).toBe(2); // the capture, and the closed request sheet
    // Booking, saving and LinkedIn are still one tap away.
    const visible = closed(page);
    for (const action of ['page-action-book', 'page-action-save-contact', 'page-action-linkedin'])
      expect(visible).toContain(`id="${action}"`);
  });
  it('failed: keeps the template note, below the capture', () => {
    const page = render(view('failed'));
    expect(page.indexOf(MAIN)).toBeLessThan(page.indexOf('good to meet you at Example Event'));
  });
  it('steps aside once the rep can reach them, or they booked, asked, or the lead is closed', () => {
    const pending = view('pending');
    for (const page of [
      render(pending, { contactKnown: true }),
      render({ page: { ...pending.page, booked: true } }),
      render({ page: { ...pending.page, asked: true } }),
      render({ ...pending, session: { followup_outcome: 'dropped' } }),
      render({ ...pending, rep: { contactForm: { ...rep.contactForm, enabled: false } } }),
    ])
      expect(page).not.toContain(MAIN);
  });
});

describe('when there is a note', () => {
  it.each(['completed', 'crafting'])(
    '%s: asks after the note, quietly, only if needed',
    (state) => {
      const resolved = state === 'completed' ? {} : { page: { view: { state } } };
      const page = render(resolved);
      expect(page.indexOf('good to meet you')).toBeLessThan(page.indexOf(NOTE));
      expect(mainButtons(page)).toHaveLength(1);
      expect(render(resolved, { contactKnown: true })).not.toContain(NOTE);
    },
  );
  it('booked: says so where the button was, and asks for nothing', () => {
    const page = render({ page: { booked: true, repliesOpen: false } });
    expect(page).toContain('You’re booked in with Alex.');
    expect(page).not.toContain(NOTE);
    expect(mainButtons(page)).toHaveLength(0);
  });
});

describe('every state', () => {
  const states: [string, Over, Props][] = [
    ['no note', view('pending'), {}],
    ['writing', view('crafting'), {}],
    ['failed', view('failed'), {}],
    ['note, contact known', {}, { contactKnown: true }],
    ['note, no contact', {}, {}],
    ['booked', { page: { booked: true } }, {}],
    ['held', { page: { held: true } }, {}],
    ['preview', {}, { preview: true }],
  ];
  it.each(states)(
    '%s: renders, never repeats the greeting, keeps its links',
    (name, over, props) => {
      const page = render(over, props);
      expect(count(text(page).toLowerCase(), 'good to meet you')).toBeLessThanOrEqual(1);
      expect(page).toContain('Why am I seeing this?');
      expect(page).toContain('href="/privacy"');
      expect(page.includes('Remove my details')).toBe(name !== 'preview');
      expect(page).not.toMatch(/What would help you most|Was this page useful/);
      expect(page).not.toMatch(/undefined|null|NaN/);
    },
  );
  it.each(states)(
    '%s: never carries a contact, and never what the rep typed',
    (_n, over, props) => {
      const secret = {
        prospect_email: 'sarah@private.example',
        prospect_phone: '+447700900999',
        prospect_submitted_email: 'other@private.example',
        custom_problems: 'investor: private words',
      };
      const page = render({ ...over, session: { ...over.session, ...secret } }, props);
      expect(page).not.toMatch(/private\.example|7700900999|private words/);
    },
  );
  it('the preview explains the question instead of asking it', () => {
    const page = render({}, { preview: true });
    expect(page).toContain('the page asks for one here');
    expect(page).not.toContain(NOTE);
  });
});

describe('less on the page', () => {
  it('brings the two hidden blocks back with a switch', async () => {
    const { prelude } = await prerender(
      createElement(ProspectView, {
        resolved: make(),
        switches: { pulse: true, feedback: true },
      }),
    );
    const page = await new Response(prelude).text();
    expect(page).toContain('What would help you most?');
    expect(page).toContain('Was this page useful?');
  });
  it('keeps the assistant as a row in the list, not a floating button', () => {
    expect(render()).toMatch(/class="[^"]*rows[^"]*"[\s\S]*Ask Alex’s assistant/);
  });
  it('shows the three checks once: in the visual, with the reason left in the row', () => {
    const playbook = {
      why: 'Nobody owns it.',
      checks: ['Name one owner', 'Agree the number', 'Book the review'],
      resourceUrl: null,
    };
    const page = render({ page: { playbook } });
    expect(count(page, 'Name one owner')).toBe(1);
    expect(closed(page)).toContain('Name one owner');
    expect(page).toContain('Nobody owns it.');
  });
});

describe('names and scripts', () => {
  it.each([
    ['أحمد', 'مريم الهاشمي', 'تأخر التسليم'],
    ['李雷', '王小明', '没有人跟进客户'],
    ['Wolfeschlegelsteinhausenbergerdorff', 'Bartholomew-Alexander Example', 'x'.repeat(200)],
  ])('keeps %s, the rep and the topic whole and isolated', (name, fullName, topic) => {
    const page = render({
      rep: { fullName },
      session: { prospect_name: name, problems: [topic] },
    });
    expect(page).toContain(`<bdi>${name}</bdi>`);
    expect(page).toContain(`<bdi>${fullName}</bdi>`);
    expect(page).toMatch(new RegExp(`<mark dir="auto">${topic}</mark>`));
  });
});

describe('the rep’s own card', () => {
  const card = (over = {}, props = {}) =>
    renderToStaticMarkup(
      createElement(OwnerCard, {
        resolved: {
          audience: 'owner',
          code: 'ABCDEFGH',
          ownerId: 'o',
          cardId: 'c',
          unverified: false,
          cardStatus: 'registered',
          sessionId: 's1',
          rep,
          business: null,
          showcase: { items: [], quote: null },
          ...over,
        } as never,
        ...props,
      }),
    );
  it('swaps details as the main action and promises nothing about a talk it knows nothing of', () => {
    const page = card();
    expect(page).toContain('Swap details with Alex');
    expect(page).not.toContain('what you talked about');
    expect(mainButtons(page)).toHaveLength(1);
    expect(page).toContain('Book a 30-min call');
  });
  it('goes back to booking once someone left a contact, or when nothing could be saved', () => {
    expect(card({}, { contactKnown: true })).not.toContain('Swap details with');
    expect(card({ sessionId: null, screenQr: true })).not.toContain('Swap details with');
    expect(mainButtons(card({}, { contactKnown: true }))).toHaveLength(1);
  });
});
