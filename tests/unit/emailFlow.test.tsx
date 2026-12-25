import { emailEntryHref } from '@/lib/domain/lead-tabs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const send = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
vi.mock('@/lib/http/client', () => ({
  apiSend: send,
  ApiError: class ApiError extends Error {},
}));

import {
  Composer,
  clearReturn,
  readReturn,
  rememberReturn,
} from '@/app/(app)/sessions/[id]/edit/composer';
import type { ComposerChannel, ComposerContacts } from '@/lib/followup/composer';

const noEmail: ComposerContacts = { email: null, whatsapp: null, sms: null, linkedin: null };
const ai = Object.fromEntries(
  (['email', 'whatsapp', 'sms', 'linkedin'] as const).map((c) => [
    c,
    { body: `Draft ${c}`, subject: 'Good to meet you', versionId: null },
  ]),
) as Record<ComposerChannel, { body: string; subject: string; versionId: null }>;

const render = (contacts: ComposerContacts = noEmail) =>
  renderToStaticMarkup(
    <Composer
      sessionId="s1"
      first="Sam"
      contacts={contacts}
      initialChannel="email"
      ai={ai}
      pinned={null}
      point={null}
      state={{ latest: {}, pending: null, reminder: null, history: [] }}
      closed={null}
      request={null}
      timeZone="UTC"
    />,
  );

let data: Map<string, string>;
beforeEach(() => {
  data = new Map();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  send.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

it('drafts an email for a saved lead with no address and shows a consented entry shortcut', () => {
  const html = render();
  expect(html).toContain('Draft email');
  expect(html).toContain('No email address for <bdi dir="auto">Sam</bdi> yet.');
  expect(html).toContain('We never guess it');
  expect(html).toContain('Add their email address');
  expect(html).toContain(`href="${emailEntryHref('s1').replace(/&/g, '&amp;')}"`);
  expect(html).toContain('Add email address');
  // Nothing is ready to open, and no address is invented.
  expect(html).not.toContain('mailto:');
  expect(html).not.toContain('Open email');
  expect(send).not.toHaveBeenCalled();
});

it('links to the email field in Details and asks to return to Follow up', () => {
  expect(emailEntryHref('a b')).toBe('/sessions/a%20b/edit?tab=details&return=follow#email');
});

it('keeps the usual hand-off once an address exists', () => {
  const html = render({ ...noEmail, email: 'sam@example.com' });
  expect(html).toContain('Get Email ready');
  expect(html).not.toContain('Add their email address');
});

it('remembers the channel to return to, briefly, and only a known channel', () => {
  rememberReturn('s1', 'email');
  expect(readReturn('s1')).toBe('email');
  // Reading does not consume it (a repeated effect gets the same answer).
  expect(readReturn('s1')).toBe('email');
  expect(readReturn('s1', Date.now() + 31 * 60_000)).toBeNull();
  clearReturn('s1');
  expect(readReturn('s1')).toBeNull();
  data.set('followup-return:s1', JSON.stringify({ channel: 'fax', at: Date.now() }));
  expect(readReturn('s1')).toBeNull();
  data.set('followup-return:s1', 'not json');
  expect(readReturn('s1')).toBeNull();
});

it('never sends or calls the server while leaving for Details', () => {
  render();
  rememberReturn('s1', 'email');
  expect(send).not.toHaveBeenCalled();
  expect(nav.push).not.toHaveBeenCalled();
});
