import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://insignar.com', ALLOWED_ORIGINS: [] as string[] },
}));
vi.mock('@/lib/env', () => ({ env: state.env }));

import { sameOrigin } from '@/lib/security/origin';
import { serverEnvSchema } from '@/lib/env.schema';

const req = (headers: Record<string, string>) =>
  new Request('https://insignar.com/x', { method: 'POST', headers });

beforeEach(() => {
  state.env.NEXT_PUBLIC_APP_URL = 'https://insignar.com';
  state.env.ALLOWED_ORIGINS = [];
});

describe('sameOrigin', () => {
  it('allows the apex and the www twin, whichever is configured', () => {
    expect(sameOrigin(req({ origin: 'https://insignar.com' }))).toBe(true);
    expect(sameOrigin(req({ origin: 'https://www.insignar.com' }))).toBe(true);
    state.env.NEXT_PUBLIC_APP_URL = 'https://www.insignar.com';
    expect(sameOrigin(req({ origin: 'https://insignar.com' }))).toBe(true);
  });

  it('refuses previews, other sites, http and lookalikes', () => {
    for (const origin of [
      'https://insignar-git-x.vercel.app',
      'https://evil.example',
      'http://insignar.com',
      'https://insignar.com.evil.example',
      'https://other.insignar.com',
    ])
      expect(sameOrigin(req({ origin })), origin).toBe(false);
  });

  it('allows an explicit ALLOWED_ORIGINS entry', () => {
    state.env.ALLOWED_ORIGINS = ['https://insignar.co.uk'];
    expect(sameOrigin(req({ origin: 'https://insignar.co.uk' }))).toBe(true);
  });

  it('without Origin, accepts only same-origin fetch metadata', () => {
    expect(sameOrigin(req({ 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(sameOrigin(req({ 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(sameOrigin(req({ 'sec-fetch-site': 'same-site' }))).toBe(false);
    expect(sameOrigin(req({}))).toBe(false);
  });
});

describe('ALLOWED_ORIGINS env', () => {
  const base = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'k',
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k',
    NEXT_PUBLIC_APP_URL: 'https://insignar.com',
    WORKER_SECRET: 'a'.repeat(32),
    CRON_SECRET: 'b'.repeat(32),
  };
  it('is optional, and parses https origins', () => {
    expect(serverEnvSchema.parse(base).ALLOWED_ORIGINS).toEqual([]);
    expect(
      serverEnvSchema.parse({ ...base, ALLOWED_ORIGINS: 'https://a.com/x, https://b.com' })
        .ALLOWED_ORIGINS,
    ).toEqual(['https://a.com', 'https://b.com']);
  });
  it('rejects http and junk', () => {
    expect(serverEnvSchema.safeParse({ ...base, ALLOWED_ORIGINS: 'http://a.com' }).success).toBe(
      false,
    );
    expect(serverEnvSchema.safeParse({ ...base, ALLOWED_ORIGINS: 'nope' }).success).toBe(false);
  });
});
