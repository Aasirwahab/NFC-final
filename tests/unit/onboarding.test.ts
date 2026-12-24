import { describe, expect, it, vi } from 'vitest';
import type { SetupProgress } from '@/lib/db/rep';
import { needsWelcome, setupSteps, siteHost, splitContact, withHttps } from '@/lib/rep/onboarding';
import { READING_GIVES_UP_MS, toSetup } from '@/lib/rep/onboarding-store';

// The store opens the database client on import; these tests only use its pure helpers.
vi.mock('@/lib/db/service', () => ({ serviceClient: vi.fn() }));

const progress: SetupProgress = {
  photo: false,
  business: false,
  booking: false,
  playbook: false,
  tapTested: false,
};
const profile = {
  full_name: 'Maya Lane',
  title: 'Sales rep',
  contact_email: 'maya@example.test',
  phone: null,
  linkedin_url: null,
};
const done = (...args: Parameters<typeof setupSteps>) =>
  setupSteps(...args).map((step) => step.done);

describe('the one setup checklist', () => {
  it('links each step to the screen that finishes it', () => {
    expect(setupSteps(null, progress).map(({ href, done }) => [href, done])).toEqual([
      ['/settings/card', false],
      ['/settings/card#booking_url', false],
      ['/settings/portfolio', false],
      ['/settings/topics', false],
      ['/cards#tap-guide', false],
    ]);
  });

  it('ticks each step by itself', () => {
    expect(done(profile, { ...progress, photo: true, business: true })).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(done(null, { ...progress, playbook: true, tapTested: true })).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it('needs a photo, name and title for the profile', () => {
    expect(done({ ...profile, title: ' ' }, { ...progress, photo: true })[0]).toBe(false);
    expect(done(profile, progress)[0]).toBe(false);
  });

  it('needs one usable way to be reached', () => {
    const none = { ...profile, contact_email: null };
    expect(done(none, progress)[1]).toBe(false);
    expect(done({ ...none, contact_email: 'invalid', phone: '1' }, progress)[1]).toBe(false);
    expect(done(none, { ...progress, booking: true })[1]).toBe(true);
  });
});

describe('who is sent to first-time setup', () => {
  const bare = {
    title: null,
    photo_url: null,
    booking_url: null,
    bio: null,
    linkedin_url: null,
    phone: null,
    contact_email: null,
  };
  const input = { setup: null, sessions: 0, events: 0, profile: bare, progress };

  it('sends an account nobody has used, with or without the name from sign-up', () => {
    expect(needsWelcome(input)).toBe(true);
    expect(needsWelcome({ ...input, profile: null })).toBe(true);
  });

  it.each([
    ['a person saved', { sessions: 1 }],
    ['an event', { events: 1 }],
    ['a title', { profile: { ...bare, title: 'Rep' } }],
    ['a photo', { profile: { ...bare, photo_url: 'https://example.test/a.jpg' } }],
    ['a booking link', { profile: { ...bare, booking_url: 'https://cal.com/a/b' } }],
    ['a portfolio', { progress: { ...progress, business: true } }],
    ['topics', { progress: { ...progress, playbook: true } }],
    ['a person since removed', { progress: { ...progress, tapTested: true } }],
  ])('leaves an existing rep with %s on Today', (_label, over) => {
    expect(needsWelcome({ ...input, ...over })).toBe(false);
  });

  it('brings back someone who stopped halfway, but not once finished or at work', () => {
    const started = { ...input, profile: { ...bare, title: 'Rep' } };
    expect(needsWelcome({ ...started, setup: { finished: false } })).toBe(true);
    expect(needsWelcome({ ...started, setup: { finished: true } })).toBe(false);
    expect(needsWelcome({ ...started, setup: { finished: false }, sessions: 1 })).toBe(false);
  });
});

describe('what a rep types', () => {
  it('adds https only where there is no scheme', () => {
    expect(withHttps(' acme.com/a ')).toBe('https://acme.com/a');
    expect(withHttps('http://acme.com')).toBe('http://acme.com');
    expect(withHttps('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(withHttps('  ')).toBe('');
  });

  it('tells a phone from an email, and refuses anything else', () => {
    expect(splitContact('a@example.test')).toEqual({
      contact_email: 'a@example.test',
      phone: null,
    });
    expect(splitContact('+44 20 7946 0000')).toEqual({
      contact_email: null,
      phone: '+44 20 7946 0000',
    });
    expect(splitContact('hello')).toBeNull();
  });

  it('names a website by its host', () => {
    expect(siteHost('https://www.acme.com/x')).toBe('acme.com');
    expect(siteHost(null)).toBe('');
  });
});

describe('a stored setup row', () => {
  const now = Date.parse('2026-12-24T10:00:00Z');
  const row = {
    user_id: 'rep',
    step: 2,
    finished_at: null,
    practice: 'ready',
    site_url: 'https://acme.com/',
    site_status: 'reading',
    site_started_at: new Date(now - 5_000).toISOString(),
    site_drafts: null,
    created_at: '',
    updated_at: '',
  };

  it('stops waiting for a reading whose server went away', () => {
    expect(toSetup(row, now).site?.status).toBe('reading');
    expect(toSetup(row, now + READING_GIVES_UP_MS).site?.status).toBe('failed');
    expect(toSetup({ ...row, site_started_at: null }, now)).toMatchObject({ step: 2 });
  });

  it('shows drafts only when they are ready and make sense', () => {
    const ready = { ...row, site_status: 'ready', site_drafts: { tagline: ' Fleet tracking ' } };
    expect(toSetup(ready, now).site?.drafts).toEqual({ tagline: 'Fleet tracking' });
    expect(toSetup({ ...ready, site_drafts: { tagline: 7 } }, now).site).toMatchObject({
      status: 'empty',
      drafts: null,
    });
    expect(toSetup({ ...ready, site_status: 'kept' }, now).site?.drafts).toBeNull();
  });
});
