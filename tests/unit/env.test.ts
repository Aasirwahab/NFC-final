import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { productionModelIssues, serverEnvSchema } from '@/lib/env.schema';

/** The smallest environment that should boot. */
const valid = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  NEXT_PUBLIC_APP_URL: 'https://taplead.app',
  WORKER_SECRET: 'a'.repeat(32),
  CRON_SECRET: 'b'.repeat(32),
};

describe('server environment (§22.3)', () => {
  it('accepts a minimal valid environment and applies defaults', () => {
    const parsed = serverEnvSchema.parse(valid);
    expect(parsed.JOB_CONCURRENCY).toBe(4);
    expect(parsed.JOB_BATCH).toBe(10);
    expect(parsed.CHAT_ENABLED).toBe(true);
    expect(parsed.MODEL_PITCH).toBe('mock');
  });

  it('keeps right moment off unless explicitly enabled', () => {
    expect(serverEnvSchema.parse(valid).RIGHT_MOMENT_ENABLED).toBe(false);
    expect(
      serverEnvSchema.parse({ ...valid, RIGHT_MOMENT_ENABLED: 'false' }).RIGHT_MOMENT_ENABLED,
    ).toBe(false);
    expect(
      serverEnvSchema.parse({ ...valid, RIGHT_MOMENT_ENABLED: 'true' }).RIGHT_MOMENT_ENABLED,
    ).toBe(true);
  });

  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['true', true],
  ])('sets the needs summary switch from %s to %s', (value, enabled) => {
    expect(
      serverEnvSchema.parse({ ...valid, NEEDS_SUMMARY_ENABLED: value }).NEEDS_SUMMARY_ENABLED,
    ).toBe(enabled);
  });

  it('keeps people search off by default and requires an Exa key when enabled', () => {
    expect(serverEnvSchema.parse(valid).PEOPLE_SEARCH_ENABLED).toBe(false);
    const enabled = { ...valid, PEOPLE_SEARCH_ENABLED: 'true' };
    expect(() =>
      serverEnvSchema.parse({ ...enabled, SEARCH_PROVIDER: 'serper', SEARCH_API_KEY: 'fake' }),
    ).toThrow(/PEOPLE_SEARCH_ENABLED.*Exa/);
    expect(
      serverEnvSchema.parse({ ...enabled, EXA_API_KEY: 'fictional' }).PEOPLE_SEARCH_ENABLED,
    ).toBe(true);
    for (const slot of ['SEARCH', 'SEARCH_FALLBACK', 'SEARCH_FALLBACK2']) {
      expect(
        serverEnvSchema.parse({
          ...enabled,
          [`${slot}_PROVIDER`]: 'exa',
          [`${slot}_API_KEY`]: 'fictional',
        }).PEOPLE_SEARCH_ENABLED,
      ).toBe(true);
    }
  });

  it('keeps single API auth off unless asked', () => {
    expect(serverEnvSchema.parse(valid).API_SINGLE_AUTH).toBe(false);
    expect(serverEnvSchema.parse({ ...valid, API_SINGLE_AUTH: 'true' }).API_SINGLE_AUTH).toBe(true);
  });

  it('keeps the plan-first pitch off unless asked', () => {
    expect(serverEnvSchema.parse(valid).PLAN_PITCH_ENABLED).toBe(false);
    expect(serverEnvSchema.parse({ ...valid, PLAN_PITCH_ENABLED: '' }).PLAN_PITCH_ENABLED).toBe(
      false,
    );
    expect(serverEnvSchema.parse({ ...valid, PLAN_PITCH_ENABLED: 'true' }).PLAN_PITCH_ENABLED).toBe(
      true,
    );
  });

  it('keeps pitch v13 off unless asked (kill switch)', () => {
    expect(serverEnvSchema.parse(valid).PITCH_V13_ENABLED).toBe(false);
    expect(serverEnvSchema.parse({ ...valid, PITCH_V13_ENABLED: '' }).PITCH_V13_ENABLED).toBe(
      false,
    );
    expect(serverEnvSchema.parse({ ...valid, PITCH_V13_ENABLED: 'true' }).PITCH_V13_ENABLED).toBe(
      true,
    );
  });

  it('rejects a missing required secret (Phase 0 done-when)', () => {
    for (const key of Object.keys(valid) as (keyof typeof valid)[]) {
      const without: Partial<typeof valid> = { ...valid };
      delete without[key];
      const result = serverEnvSchema.safeParse(without);
      expect(result.success, `removing ${key} should fail`).toBe(false);
    }
  });

  it('rejects a short worker or cron secret', () => {
    expect(serverEnvSchema.safeParse({ ...valid, WORKER_SECRET: 'short' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, CRON_SECRET: 'short' }).success).toBe(false);
  });

  it('requires Upstash in production only, so limits cannot be silently off', () => {
    const prod = {
      ...valid,
      VERCEL_ENV: 'production',
      MODEL_PROVIDER: 'openrouter',
      MODEL_PITCH: 'anthropic/claude-x',
      MODEL_CHAT: 'anthropic/claude-x',
      MODEL_API_KEY: 'key',
    };
    const result = serverEnvSchema.safeParse(prod);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path[0])).toEqual([
      'UPSTASH_REDIS_REST_URL',
      'UPSTASH_REDIS_REST_TOKEN',
    ]);
    expect(
      serverEnvSchema.safeParse({
        ...prod,
        UPSTASH_REDIS_REST_URL: 'https://redis.example.com',
        UPSTASH_REDIS_REST_TOKEN: 'token',
      }).success,
    ).toBe(true);
    expect(serverEnvSchema.safeParse({ ...valid, VERCEL_ENV: 'preview' }).success).toBe(true);
    expect(serverEnvSchema.safeParse(valid).success).toBe(true);
  });

  it('refuses mock models and non-ZDR routing in a production build only', () => {
    const prod = {
      VERCEL_ENV: 'production',
      MODEL_PITCH: 'mock',
      MODEL_CHAT: 'mock',
      MODEL_RESEARCH: 'mock',
    };
    expect(productionModelIssues(prod).map((i) => i.split(':')[0])).toEqual([
      'MODEL_PITCH',
      'MODEL_CHAT',
      'MODEL_RESEARCH',
      'MODEL_PROVIDER',
    ]);
    // Unset pitch and chat models default to the mock.
    expect(
      productionModelIssues({ VERCEL_ENV: 'production', MODEL_PROVIDER: 'openrouter' }),
    ).toHaveLength(2);
    const real = {
      VERCEL_ENV: 'production',
      MODEL_PITCH: 'anthropic/claude-x',
      MODEL_CHAT: 'anthropic/claude-x',
    };
    expect(productionModelIssues({ ...real, MODEL_PROVIDER: 'gateway' })).toHaveLength(1);
    expect(productionModelIssues({ ...real, MODEL_PROVIDER: 'openrouter' })).toEqual([]);
    // Local, test and preview keep the offline mock.
    expect(productionModelIssues({ ...prod, VERCEL_ENV: 'preview' })).toEqual([]);
    expect(productionModelIssues({ ...prod, VERCEL_ENV: undefined })).toEqual([]);
  });

  it('still boots a misconfigured production at runtime, so health and removal keep answering', () => {
    expect(
      serverEnvSchema.safeParse({
        ...valid,
        VERCEL_ENV: 'production',
        UPSTASH_REDIS_REST_URL: 'https://redis.example.com',
        UPSTASH_REDIS_REST_TOKEN: 'token',
        MODEL_PITCH: 'mock',
        MODEL_CHAT: 'mock',
      }).success,
    ).toBe(true);
  });

  it('refuses a Resend key with no sender, rather than failing on the first alert', () => {
    expect(serverEnvSchema.safeParse({ ...valid, RESEND_API_KEY: 're_123' }).success).toBe(false);
    expect(
      serverEnvSchema.safeParse({
        ...valid,
        RESEND_API_KEY: 're_123',
        EMAIL_FROM: 'INSIGNAR <alerts@taplead.app>',
      }).success,
    ).toBe(true);
  });

  it('refuses any real search provider without a key, serpapi included (T-010)', () => {
    for (const SEARCH_PROVIDER of ['brave', 'serper', 'serpapi', 'exa']) {
      expect(serverEnvSchema.safeParse({ ...valid, SEARCH_PROVIDER }).success).toBe(false);
      expect(
        serverEnvSchema.safeParse({ ...valid, SEARCH_PROVIDER, SEARCH_API_KEY: 'k' }).success,
      ).toBe(true);
    }
    expect(serverEnvSchema.safeParse({ ...valid, SEARCH_PROVIDER: 'mock' }).success).toBe(true);
  });

  it('refuses either fallback provider without its key', () => {
    for (const [provider, key] of [
      ['SEARCH_FALLBACK_PROVIDER', 'SEARCH_FALLBACK_API_KEY'],
      ['SEARCH_FALLBACK2_PROVIDER', 'SEARCH_FALLBACK2_API_KEY'],
    ] as const) {
      expect(serverEnvSchema.safeParse({ ...valid, [provider]: 'serpapi' }).success).toBe(false);
      expect(
        serverEnvSchema.safeParse({ ...valid, [provider]: 'serpapi', [key]: 'k' }).success,
      ).toBe(true);
    }
  });

  it('rejects a malformed URL rather than booting half-configured', () => {
    expect(serverEnvSchema.safeParse({ ...valid, SUPABASE_URL: 'not-a-url' }).success).toBe(false);
  });

  it('treats a blank optional value as unset, not as invalid', () => {
    // .env files carry unset variables as empty strings.
    const parsed = serverEnvSchema.parse({
      ...valid,
      UPSTASH_REDIS_REST_URL: '',
      MODEL_API_KEY: '',
      RESEND_API_KEY: '',
    });
    expect(parsed.UPSTASH_REDIS_REST_URL).toBeUndefined();
    expect(parsed.MODEL_API_KEY).toBeUndefined();
  });

  it('turns the chat kill switch into a boolean', () => {
    expect(serverEnvSchema.parse({ ...valid, CHAT_ENABLED: 'false' }).CHAT_ENABLED).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, CHAT_ENABLED: 'yes' }).success).toBe(false);
  });
});

describe('build gate (scripts/check-env.ts)', () => {
  // Runs the real prebuild script in an empty folder, so it loads no local env file.
  const build = (extra: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'check-env-'));
    try {
      return spawnSync(
        process.execPath,
        [
          '--import',
          pathToFileURL(join(process.cwd(), 'node_modules', 'tsx', 'dist', 'loader.mjs')).href,
          join(process.cwd(), 'scripts', 'check-env.ts'),
        ],
        {
          cwd: dir,
          env: { NODE_ENV: 'production', PATH: process.env.PATH, ...valid, ...extra },
          encoding: 'utf8',
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const prod = {
    VERCEL_ENV: 'production',
    UPSTASH_REDIS_REST_URL: 'https://redis.example.com',
    UPSTASH_REDIS_REST_TOKEN: 'token',
  };

  it('fails a production build on the mock models, and passes a real one', () => {
    const mocked = build(prod);
    expect(mocked.status).toBe(1);
    expect(mocked.stderr).toContain('MODEL_PITCH');
    expect(
      build({
        ...prod,
        MODEL_PROVIDER: 'openrouter',
        MODEL_API_KEY: 'key',
        MODEL_PITCH: 'anthropic/claude-x',
        MODEL_CHAT: 'anthropic/claude-x',
      }).status,
    ).toBe(0);
    expect(build({}).status).toBe(0);
  }, 30_000);
});

describe('job model settings', () => {
  it('accepts minimal reasoning and an optional fallback model for scanning', () => {
    expect(serverEnvSchema.parse(valid)).toMatchObject({ MODEL_SCAN_FALLBACK_THINKING: 'default' });
    expect(
      serverEnvSchema.parse({
        ...valid,
        MODEL_PROVIDER: 'openrouter',
        MODEL_API_KEY: 'key',
        MODEL_SCAN_THINKING: 'minimal',
        MODEL_SCAN_FALLBACK: 'test/fallback',
        MODEL_SCAN_FALLBACK_THINKING: 'off',
      }),
    ).toMatchObject({
      MODEL_SCAN_THINKING: 'minimal',
      MODEL_SCAN_FALLBACK: 'test/fallback',
      MODEL_SCAN_FALLBACK_THINKING: 'off',
    });
  });

  it('requires provider access and OpenRouter for non-default fallback thinking', () => {
    const result = serverEnvSchema.safeParse({
      ...valid,
      MODEL_SCAN_FALLBACK: 'test/fallback',
      MODEL_SCAN_FALLBACK_THINKING: 'minimal',
    });
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      ['MODEL_API_KEY'],
      ['MODEL_SCAN_FALLBACK_THINKING'],
    ]);
  });

  it('rejects non-default thinking on the gateway', () => {
    const result = serverEnvSchema.safeParse({ ...valid, MODEL_PLAN_THINKING: 'off' });
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['MODEL_PLAN_THINKING'],
        message: expect.stringContaining('openrouter'),
      }),
    );
  });

  it('requires a model key for an explicit real note model', () => {
    expect(serverEnvSchema.safeParse({ ...valid, MODEL_NOTE: 'test/note' }).success).toBe(false);
  });

  it('rejects explicit mock overrides in production', () => {
    expect(
      productionModelIssues({
        VERCEL_ENV: 'production',
        MODEL_PROVIDER: 'openrouter',
        MODEL_PITCH: 'test/pitch',
        MODEL_CHAT: 'test/chat',
        MODEL_NOTE: 'mock',
        MODEL_PLAN: 'mock',
        MODEL_REWRITE: 'mock',
      }).map((issue) => issue.split(':')[0]),
    ).toEqual(['MODEL_NOTE', 'MODEL_PLAN', 'MODEL_REWRITE']);
  });

  it('validates the decisions endpoint and likely threshold', () => {
    expect(serverEnvSchema.safeParse({ ...valid, DECISION_API: 'beta' }).success).toBe(false);
    expect(serverEnvSchema.safeParse({ ...valid, DECISION_LIKELY_MIN: '0.49' }).success).toBe(
      false,
    );
    expect(serverEnvSchema.safeParse({ ...valid, DECISION_LIKELY_MIN: '0.999' }).success).toBe(
      false,
    );
    expect(serverEnvSchema.parse({ ...valid, DECISION_LIKELY_MIN: '0.99' })).toMatchObject({
      DECISION_API: 'alpha',
      DECISION_LIKELY_MIN: 0.99,
    });
  });
});

it.each([{ DECISION_MODEL: 'test/primary' }, { DECISION_MODEL_FALLBACK: 'test/fallback' }])(
  'requires a calibrated likely threshold for %o',
  (override) => {
    const result = serverEnvSchema.safeParse({ ...valid, ...override });
    expect(result.error?.issues ?? []).toContainEqual(
      expect.objectContaining({
        path: ['DECISION_LIKELY_MIN'],
        message: expect.stringContaining('required'),
      }),
    );
    expect(
      serverEnvSchema.safeParse({ ...valid, ...override, DECISION_LIKELY_MIN: '0.8' }).success,
    ).toBe(true);
  },
);

it('keeps the calibrated default and treats a mock fallback as unset', () => {
  expect(
    serverEnvSchema.safeParse({
      ...valid,
      DECISION_MODEL: 'typesafe/jev-1.13',
      DECISION_MODEL_FALLBACK: 'mock',
    }).success,
  ).toBe(true);
});

it('keeps speech optional, and requires an OpenRouter key for either real speech model', () => {
  const unset = serverEnvSchema.parse({
    ...valid,
    MODEL_SPEECH: '',
    MODEL_SPEECH_FALLBACK: 'mock',
  });
  expect(unset.MODEL_SPEECH).toBeUndefined();
  expect(unset.MODEL_SPEECH_FALLBACK).toBe('mock');
  for (const key of ['MODEL_SPEECH', 'MODEL_SPEECH_FALLBACK']) {
    const configured = { ...valid, [key]: 'test/speech' };
    const invalid = serverEnvSchema.safeParse(configured);
    expect(invalid.error?.issues.map((issue) => issue.path[0])).toEqual(['MODEL_API_KEY', key]);
    expect(
      serverEnvSchema.safeParse({
        ...configured,
        MODEL_API_KEY: 'fake',
        MODEL_PROVIDER: 'openrouter',
      }).success,
    ).toBe(true);
  }
});
