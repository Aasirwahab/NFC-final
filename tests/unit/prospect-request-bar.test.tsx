import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { BookMeetingAction } from '@/app/c/[code]/booking';
import { ProspectRequest } from '@/app/c/[code]/prospect-request';
import type { RequestChannel } from '@/lib/domain/prospect-requests-view';
import styles from '@/app/ui-slice.module.css';

const useState = vi.hoisted(() => vi.fn());
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  useState.mockImplementation(react.useState);
  return { ...react, useState };
});

let channels: RequestChannel[] = ['whatsapp', 'email', 'text'];

function bar() {
  return renderToStaticMarkup(
    <ProspectRequest
      code="ABCDEFGH"
      first="Sam"
      channels={channels}
      footer={<footer>Privacy</footer>}
    >
      <BookMeetingAction
        code="ABCDEFGH"
        link={{ kind: 'cal', calOrigin: 'https://cal.com', calLink: 'sam/15min' }}
      />
    </ProspectRequest>,
  );
}

it('puts the request dialog after the sticky control as a sibling of the bar', () => {
  const markup = bar();
  expect(markup).toContain(styles.stickyActionControl);
  expect(markup).toMatch(
    /Book a meeting.*Ask Sam to message you<\/button><\/div><\/div><\/div><dialog/,
  );
  expect(markup).toContain('id="request-contact"');
});

it('replaces the request action with the persisted channel and withdrawal control', () => {
  // Seed only ProspectRequest's first state hook. The form and StickyAction use real state.
  useState.mockReturnValueOnce([
    { id: 'r1', kind: 'details', channel: 'whatsapp', status: 'open' },
    vi.fn(),
  ]);
  const markup = bar();
  expect(markup).toMatch(
    /Book a meeting.*Request sent · WhatsApp.*<button[^>]*>Withdraw<\/button>/,
  );
  expect(markup).not.toContain('Ask Sam to message you');
  expect(markup).toMatch(/<dialog.*Request sent to Sam.*>Done<.*>Withdraw my request</);
});

it.each([
  ['withdrawn', 'Your request was withdrawn.'],
  ['done', 'Sam marked your request complete.'],
])('keeps %s status in page flow ahead of the sticky control', (status, message) => {
  useState.mockReturnValueOnce([{ id: 'r1', status }, vi.fn()]);
  const markup = bar();
  expect(markup).toContain(message);
  expect(markup.indexOf(message)).toBeLessThan(markup.indexOf('<footer>'));
  expect(markup.indexOf('<footer>')).toBeLessThan(markup.indexOf(styles.stickyActionControl!));
  expect(markup).toContain('Ask Sam to message you');
});

function sheet() {
  return bar().slice(bar().indexOf('<dialog'));
}

it('offers only the rep’s channels, in their order, and never Phone while it is off', () => {
  channels = ['linkedin', 'whatsapp', 'email'];
  const markup = sheet();
  expect(markup).toMatch(/LinkedIn<.*>WhatsApp<.*>Email</);
  expect(markup).not.toContain('>Call<');
  expect(markup).not.toContain('Text<');
  expect(markup).not.toContain('to call me');
  // Email is selected when offered, with consent beside the submit button.
  expect(markup).toContain('Email address');
  expect(markup).toContain('I agree Sam may email me about this request.');
  expect(markup).toMatch(/type="checkbox" required/);
  expect(markup).not.toMatch(/type="checkbox"[^>]*checked/);
});

it('offers Call only when the rep has Phone on, and never more than 3 channels', () => {
  channels = ['call', 'email', 'whatsapp'];
  const markup = sheet();
  expect(markup).toMatch(/Call<.*>Email<.*>WhatsApp</);
  expect(markup).not.toContain('LinkedIn');
  expect((markup.match(/class="[^"]*"[^>]*aria-pressed/g) ?? []).length).toBeLessThanOrEqual(3 + 3); // channel buttons plus the three best-time chips
});

it('shows the channel on the persistent strip for a LinkedIn request', () => {
  channels = ['linkedin', 'email'];
  useState.mockReturnValueOnce([
    { id: 'r1', kind: 'details', channel: 'linkedin', status: 'open' },
    vi.fn(),
  ]);
  expect(bar()).toMatch(/Request sent · LinkedIn.*Withdraw/);
});

it('keeps withdrawal available for an outstanding request after booking without a new ask', () => {
  const closed = () =>
    renderToStaticMarkup(
      <ProspectRequest
        code="ABCDEFGH"
        first="Sam"
        canAsk={false}
        channels={['email']}
        footer={<footer>Privacy</footer>}
      />,
    );
  expect(closed()).toBe('<footer>Privacy</footer>');
  useState.mockReturnValueOnce([
    { id: 'r1', kind: 'details', channel: 'email', status: 'open' },
    vi.fn(),
  ]);
  const pending = closed();
  expect(pending).toContain('Withdraw');
  expect(pending).not.toContain('Ask Sam to message you');
  useState.mockReturnValueOnce([{ id: 'r1', status: 'withdrawn' }, vi.fn()]);
  const withdrawn = closed();
  expect(withdrawn).toContain('Your request was withdrawn.');
  expect(withdrawn).not.toContain('<dialog');
});
