import { NextRequest } from 'next/server';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** /join while TEAMS_ENABLED is off: an address nobody uses, and sign-in and sign-up as they were. */
const env = vi.hoisted(() => ({ TEAMS_ENABLED: false }));
vi.mock('@/lib/env', () => ({ env }));
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('@/app/(auth)/actions', () => ({ signInAction: vi.fn() }));
vi.mock('@/app/(auth)/auth-form', () => ({ AuthForm: () => null }));
vi.mock('@/app/(auth)/sign-up/sign-up-flow', () => ({
  SignUpFlow: ({ next }: { next?: string }) => <i>{next ?? 'no next'}</i>,
}));

import SignInPage from '@/app/(auth)/sign-in/page';
import SignUpPage from '@/app/(auth)/sign-up/page';
import { proxy } from '@/proxy';

const invite = `/join/${'a'.repeat(43)}`;
const visit = (path: string) => proxy(new NextRequest(`https://app.example${path}`));
const pages = async () => {
  const props = { searchParams: Promise.resolve({ next: invite }) } as never;
  return renderToStaticMarkup(
    <>
      {await SignInPage(props)}
      {await SignUpPage(props)}
    </>,
  );
};

beforeEach(() => {
  env.TEAMS_ENABLED = false;
});
afterEach(() => vi.unstubAllEnvs());

it('is not found while teams are off, whatever comes after /join', async () => {
  vi.stubEnv('TEAMS_ENABLED', '');
  for (const path of ['/join', invite, '/report/x']) {
    const response = await visit(path);
    expect([path, response.status, response.headers.get('location')]).toEqual([path, 404, null]);
  }
  expect((await visit('/joinery')).status).toBe(200);
  const html = await pages();
  expect(html).not.toContain('/join/');
  expect(html).toContain('no next');
});

it('asks for a sign-in, and keeps the invite, while teams are on', async () => {
  vi.stubEnv('TEAMS_ENABLED', 'true');
  env.TEAMS_ENABLED = true;
  const response = await visit(invite);
  expect(response.headers.get('location')).toBe(
    `https://app.example/sign-in?next=${encodeURIComponent(invite)}`,
  );
  // A shared report needs no account.
  expect((await visit('/report/x')).status).toBe(200);
  expect(await pages()).toContain(`/sign-up?next=${invite}`);
});
