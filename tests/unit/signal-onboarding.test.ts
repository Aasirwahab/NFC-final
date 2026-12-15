import { expect, it } from 'vitest';
import { firstLeadSteps } from '@/lib/rep/onboarding';

const progress = {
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

it('links each unfinished step to its setup screen', () => {
  expect(firstLeadSteps(null, progress).map(({ href, done }) => [href, done])).toEqual([
    ['/settings/card', false],
    ['/settings/portfolio', false],
    ['/cards', false],
  ]);
});

it('tracks profile, portfolio and card progress independently of each other', () => {
  expect(
    firstLeadSteps(profile, { ...progress, photo: true, business: true }).map(({ done }) => done),
  ).toEqual([true, true, false]);
  expect(
    firstLeadSteps(null, { ...progress, playbook: true, tapTested: true }).map(({ done }) => done),
  ).toEqual([false, true, true]);
});

it('requires a title and a contact option to complete the public profile', () => {
  expect(firstLeadSteps({ ...profile, title: ' ' }, { ...progress, photo: true })[0]?.done).toBe(
    false,
  );
  expect(
    firstLeadSteps({ ...profile, contact_email: null }, { ...progress, photo: true })[0]?.done,
  ).toBe(false);
  expect(
    firstLeadSteps(
      { ...profile, contact_email: null },
      { ...progress, photo: true, booking: true },
    )[0]?.done,
  ).toBe(true);
});

it('requires a usable public contact option', () => {
  expect(
    firstLeadSteps(
      { ...profile, contact_email: 'invalid', phone: '1' },
      { ...progress, photo: true },
    )[0]?.done,
  ).toBe(false);
});
