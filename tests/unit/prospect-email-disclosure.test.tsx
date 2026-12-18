import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { EmailMe } from '@/app/c/[code]/email-me';

const { apiSend, useState } = vi.hoisted(() => ({ apiSend: vi.fn(), useState: vi.fn() }));
vi.mock('@/lib/http/client', async (load) => ({
  ...(await load<typeof import('@/lib/http/client')>()),
  apiSend,
}));
vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useState,
  useRef: (current: boolean) => ({ current }),
}));

const email = 'test@example.org';
const setMessage = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
});

function openForm(includeProfile: boolean, linkedin = '') {
  for (const value of [true, email, linkedin, includeProfile, 'idle'])
    useState.mockReturnValueOnce([value, vi.fn()]);
  useState.mockReturnValueOnce([null, setMessage]);
  return EmailMe({ code: 'ABCDEFGH', repFirstName: 'Sam' });
}

it('can send email alone without exposing or submitting a previously typed profile', () => {
  const form = openForm(false, 'linkedin.com/in/fixture');
  const html = renderToStaticMarkup(form);
  expect(html).not.toContain('email-me-li');
  expect(html).not.toContain('/in/fixture');
  expect(html).toContain('aria-expanded="false"');
  form.props.onSubmit({ preventDefault: vi.fn() });
  expect(apiSend).toHaveBeenCalledWith('/api/landing/ABCDEFGH/email', 'POST', { email });
});

it('accepts the example format and drops tracking parameters, even on a double tap', () => {
  const form = openForm(true, 'linkedin.com/in/fixture?trk=test');
  const html = renderToStaticMarkup(form);
  expect(html).toContain('Skip LinkedIn');
  expect(html).toContain('and any profile link you add');
  form.props.onSubmit({ preventDefault: vi.fn() });
  form.props.onSubmit({ preventDefault: vi.fn() });
  expect(apiSend).toHaveBeenCalledTimes(1);
  expect(apiSend).toHaveBeenCalledWith('/api/landing/ABCDEFGH/email', 'POST', {
    email,
    linkedin: 'https://www.linkedin.com/in/fixture',
  });
});

it('lets someone fix a company link before sending instead of silently losing it', () => {
  const form = openForm(true, 'https://linkedin.com/company/example');
  form.props.onSubmit({ preventDefault: vi.fn() });
  expect(setMessage).toHaveBeenCalledWith(expect.stringContaining('personal profile'));
  expect(apiSend).not.toHaveBeenCalled();
});

it('keeps the email and profile in the form after a failed request and permits retry', async () => {
  apiSend.mockRejectedValueOnce(new Error('timeout'));
  const setEmail = vi.fn();
  const setProfile = vi.fn();
  useState
    .mockReturnValueOnce([true, vi.fn()])
    .mockReturnValueOnce([email, setEmail])
    .mockReturnValueOnce(['linkedin.com/in/fixture', setProfile])
    .mockReturnValueOnce([true, vi.fn()])
    .mockReturnValueOnce(['idle', vi.fn()])
    .mockReturnValueOnce([null, setMessage]);
  const form = EmailMe({ code: 'ABCDEFGH', repFirstName: 'Sam' });
  form.props.onSubmit({ preventDefault: vi.fn() });
  await Promise.resolve();
  expect(setMessage).toHaveBeenCalledWith(expect.stringContaining('Check your inbox'));
  expect(setEmail).not.toHaveBeenCalled();
  expect(setProfile).not.toHaveBeenCalled();
  form.props.onSubmit({ preventDefault: vi.fn() });
  expect(apiSend).toHaveBeenCalledTimes(2);
  expect(apiSend.mock.calls[0]).toEqual(apiSend.mock.calls[1]);
});
