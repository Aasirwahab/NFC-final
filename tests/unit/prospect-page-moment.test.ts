import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: { CHAT_ENABLED: false } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => false }));

import { ProspectView } from '@/app/c/[code]/prospect-view';
import type { ProspectResolved } from '@/lib/db/landing';
import { parseContactForm } from '@/lib/domain/contact-form';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime('2026-12-23T08:00:00Z');
});
afterEach(() => vi.useRealTimers());

function page(over: Partial<ProspectResolved> = {}, viewed: string | null = null) {
  const resolved = {
    audience: 'prospect',
    code: 'ABCDEFGH',
    session: {
      id: '11111111-1111-4111-8111-111111111111',
      prospect_name: 'Sarah Example',
      problems: ['Late deliveries'],
      custom_problems: null,
      registered_at: '2026-12-22T19:00:00Z',
      first_viewed_at: viewed,
      followup_outcome: null,
    },
    view: { state: 'completed', pitch: 'Sarah, here is one idea.' },
    held: false,
    rep: {
      fullName: 'Sam Fictional',
      bookingUrl: 'https://cal.com/sam-fictional/30min',
      timezone: 'Europe/London',
      contactForm: parseContactForm(null),
      followupPrefs: parseFollowupPrefs(null),
    },
    business: { companyName: 'Fictional Ltd', tagline: 'Our tagline', services: [] },
    showcase: { items: [], quote: null },
    eventName: 'Founders Night',
    eventDate: '2026-12-22',
    playbook: null,
    repliesOpen: true,
    booked: false,
    bookingOpened: false,
    asked: false,
    ...over,
  } as unknown as ProspectResolved;
  return renderToStaticMarkup(
    createElement(ProspectView, { resolved, visitorZone: 'Europe/London' }),
  );
}

it('greets the next morning and keeps the pitch and tagline', () => {
  const html = page();
  expect(html).toContain('Good morning, Sarah');
  expect(html).toContain('Good to meet you at Founders Night last night');
  expect(html).toContain('Our tagline');
  expect(html).toContain('Book a meeting');
});

it('changes one line and the button after an unfinished booking, and never says it saw them', () => {
  const html = page({ bookingOpened: true }, '2026-12-22T20:00:00Z');
  expect(html).toContain('Still want to find a time?');
  expect(html).toContain('Pick a time');
  expect(html).not.toContain('Our tagline');
  expect(html).toContain('here is one idea');
  const intro = html.slice(html.indexOf('<h1'), html.indexOf('</section>'));
  expect(intro).not.toMatch(/saw|noticed|opened|visited|viewed|last time/i);
});

it('does not push the calendar on someone who booked or asked for a message', () => {
  for (const state of [{ booked: true }, { asked: true }])
    expect(page({ bookingOpened: true, ...state })).not.toMatch(/Still want|Pick a time/);
});
