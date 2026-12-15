import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('@/lib/http/client', () => ({
  apiSend: vi.fn(),
  ApiError: class ApiError extends Error {},
}));
// Render as the browser would, not with the server's empty snapshot.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  };
});

import { Composer } from '@/app/(app)/sessions/[id]/edit/composer';
import type { ComposerChannel, ComposerContacts } from '@/lib/followup/composer';

const contacts: ComposerContacts = {
  email: 'sam@example.com',
  whatsapp: '447700900123',
  sms: '+447700900123',
  linkedin: null,
};
const draft = (body: string) => ({ body, subject: null, versionId: null });
const ai = Object.fromEntries(
  (['email', 'whatsapp', 'sms', 'linkedin'] as const).map((c) => [c, draft(`General ${c} draft`)]),
) as Record<ComposerChannel, ReturnType<typeof draft>>;
const state = { latest: {}, pending: null, reminder: null, history: [] };

const render = (over: Partial<Parameters<typeof Composer>[0]> = {}) =>
  renderToStaticMarkup(
    <Composer
      sessionId="s1"
      first="Sam"
      contacts={contacts}
      initialChannel="email"
      ai={ai}
      pinned={null}
      point={null}
      state={state}
      closed={null}
      request={null}
      timeZone="UTC"
      {...over}
    />,
  );

it('opens the pinned version on its own channel, not the general draft', () => {
  const html = render({
    initialChannel: 'whatsapp',
    pinned: {
      versionId: '22222222-2222-4222-8222-222222222222',
      channel: 'whatsapp',
      origin: 'ai',
      body: 'The pinned WhatsApp text',
      subject: null,
    },
  });
  expect(html).toContain('The pinned WhatsApp text');
  expect(html).not.toContain('General whatsapp draft');
  expect(html).toContain('<h2 class="text-ink font-semibold">WhatsApp</h2>');
});

it('opens a pinned version of the rep’s own words in My own words', () => {
  const html = render({
    initialChannel: 'sms',
    pinned: {
      versionId: '22222222-2222-4222-8222-222222222222',
      channel: 'sms',
      origin: 'own',
      body: 'My pinned own text',
      subject: null,
    },
  });
  expect(html).toContain('My pinned own text');
  expect(html).toMatch(/aria-checked="true"[^>]*>My own words/);
});

it('opens nothing before a tap: the first button prepares, and there is no Mention', () => {
  const html = render();
  expect(html).toContain('Get Email ready');
  expect(html).not.toContain('Open email');
  expect(html).not.toContain('Ready. Tap to open');
  expect(html).not.toContain('Mention');
  // No hand-off is recorded and no "Did you send it?" without one.
  expect(html).not.toContain('Did you send it');
});

it('shows the sent question for a recorded hand-off, answered by its id', () => {
  const html = render({
    state: {
      ...state,
      pending: {
        handoffId: 'h1',
        versionId: 'v1',
        channel: 'email',
        at: '2026-12-14T10:00:00Z',
      },
    },
  });
  expect(html).toContain('Did you send it to');
});

it('does not offer another hand-off after the lead is closed', () => {
  const html = render({ closed: 'replied' });
  expect(html).toContain('Reply recorded.');
  expect(html).not.toContain('Get Email ready');
  expect(html).not.toContain('Mark replied');
});

it('keeps a pinned own email subject empty rather than using the suggested subject', () => {
  const html = render({
    ai: { ...ai, email: { ...ai.email, subject: 'Suggested subject' } },
    pinned: { versionId: 'v1', channel: 'email', origin: 'own', body: 'My words', subject: null },
  });
  expect(html).not.toContain('Suggested subject');
  expect(html).toContain('value=""');
});

it('hides the composer when the lead opted out', () => {
  const html = render({ closed: 'dropped' });
  expect(html).toContain('This lead opted out.');
  expect(html).not.toContain('Get Email ready');
});
